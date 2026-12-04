/**
 * Property-based fuzzing for the in-house XML reader (src/utils/xml.ts).
 *
 * The reader parses untrusted manifests (pom.xml, *.csproj, packages.config,
 * *.nuspec), so it must reject anything malformed with XmlParseError — never a
 * TypeError/RangeError — in linear time, and must decode well-formed documents
 * into exactly the fast-xml-parser-shaped object its callers expect.
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { parseXml, XmlParseError, type XmlObject, type XmlValue } from '../../src/utils/xml.js';

// ── Helpers ────────────────────────────────────────────────────────

/** Run `fn` and assert it either returns or throws XmlParseError. */
function parsesOrRejects(input: string, options?: Parameters<typeof parseXml>[1]): void {
  try {
    parseXml(input, options);
  } catch (e) {
    if (!(e instanceof XmlParseError)) throw e;
  }
}

function nullObject(): XmlObject {
  return Object.create(null) as XmlObject;
}

/** Same grouping rule as the reader: first value plain, repeats become an array. */
function addExpected(parent: XmlObject, key: string, value: XmlValue): void {
  if (!Object.prototype.hasOwnProperty.call(parent, key)) parent[key] = value;
  else if (Array.isArray(parent[key])) (parent[key] as XmlValue[]).push(value);
  else parent[key] = [parent[key], value];
}

/**
 * Canonical, prototype-free form for comparison: matchers special-case keys
 * such as `constructor`, so compare plain sorted entry lists instead. Also
 * asserts every result object has a null prototype.
 */
type Canon = string | Canon[] | { obj: Array<[string, Canon]> };
function canon(v: XmlValue): Canon {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(canon);
  expect(Object.getPrototypeOf(v)).toBeNull();
  return { obj: Object.keys(v).sort().map(k => [k, canon(v[k])] as [string, Canon]) };
}

const escapeText = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
const escapeAttr = (s: string) =>
  escapeText(s).replace(/"/g, '&quot;').replace(/'/g, '&apos;');

// ── Element-tree model ─────────────────────────────────────────────

type Content =
  | { kind: 'text'; text: string }
  | { kind: 'cdata'; text: string }
  | { kind: 'comment'; text: string }
  | { kind: 'el'; el: El };

interface El {
  name: string;
  attrs: Array<[string, string]>;
  content: Content[];
  selfClose: boolean;
}

/** Names that would be dangerous as plain-object keys, plus ordinary XML names. */
const DANGEROUS = ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'valueOf'];
const nameArb = fc.oneof(
  { weight: 1, arbitrary: fc.constantFrom(...DANGEROUS) },
  { weight: 1, arbitrary: fc.constantFrom('dependency', 'version', 'groupId', 'a', 'b', 'x.y', 'my-dep', 'é') },
  {
    weight: 3,
    arbitrary: fc.tuple(
      fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_'),
      fc.string({ unit: fc.constantFrom(...'abcXYZ019_.-'), maxLength: 8 }),
    ).map(([h, t]) => h + t),
  },
);

/** Text heavy in markup-significant characters, entity look-alikes, whitespace and unicode. */
const textArb = fc.string({
  unit: fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom('&', '<', '>', '"', "'", ' ', '\n', '\t', '\r', '&amp;', '&#x41;', ']]>', '--') },
    { weight: 4, arbitrary: fc.string({ unit: 'grapheme', minLength: 1, maxLength: 1 }) },
    { weight: 2, arbitrary: fc.string({ unit: 'binary', minLength: 1, maxLength: 1 }) },
  ),
  maxLength: 12,
});

const cdataArb = textArb.map(s => s.replace(/\]\]>/g, '').replace(/\r/g, ''));
const commentArb = textArb.map(s => s.replace(/-/g, '').replace(/\r/g, ''));

const { el: elArb } = fc.letrec<{ el: El; content: Content }>(tie => ({
  el: fc.record({
    name: nameArb,
    attrs: fc.uniqueArray(fc.tuple(nameArb, textArb), { selector: ([k]) => k, maxLength: 3 }),
    content: fc.array(tie('content'), { maxLength: 4 }),
    selfClose: fc.boolean(),
  }),
  content: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    fc.record({ kind: fc.constant('text' as const), text: textArb }),
    fc.record({ kind: fc.constant('cdata' as const), text: cdataArb }),
    fc.record({ kind: fc.constant('comment' as const), text: commentArb }),
    fc.record({ kind: fc.constant('el' as const), el: tie('el') }),
  ),
}));

function serialize(el: El): string {
  const attrs = el.attrs.map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join('');
  if (el.content.length === 0 && el.selfClose) return `<${el.name}${attrs}/>`;
  const body = el.content
    .map(c => {
      switch (c.kind) {
        case 'text': return escapeText(c.text);
        case 'cdata': return `<![CDATA[${c.text}]]>`;
        case 'comment': return `<!--${c.text}-->`;
        case 'el': return serialize(c.el);
      }
    })
    .join('');
  return `<${el.name}${attrs}>${body}</${el.name}>`;
}

/** What the reader must produce for `el`, built independently of the reader. */
function expected(el: El): XmlValue {
  let text = '';
  const children: Array<[string, XmlValue]> = [];
  for (const c of el.content) {
    if (c.kind === 'text' || c.kind === 'cdata') text += c.text;
    else if (c.kind === 'el') children.push([c.el.name, expected(c.el)]);
  }
  text = text.trim();
  if (el.attrs.length === 0 && children.length === 0) return text;
  const obj = nullObject();
  for (const [k, v] of el.attrs) obj[`@_${k}`] = v.trim();
  for (const [k, v] of children) addExpected(obj, k, v);
  if (text) obj['#text'] = text;
  return obj;
}

const docArb = fc.record({
  root: elArb,
  decl: fc.boolean(),
  doctype: fc.boolean(),
  trailing: fc.constantFrom('', '\n', '  \n', '<!-- end -->\n'),
});

function document(d: { root: El; decl: boolean; doctype: boolean; trailing: string }): string {
  return (d.decl ? '<?xml version="1.0" encoding="UTF-8"?>\n' : '')
    + (d.doctype ? '<!DOCTYPE project [<!ENTITY x "boom">]>\n' : '')
    + serialize(d.root)
    + d.trailing;
}

// Arbitrary strings built from XML-significant fragments reach deep parser states
// far more often than uniformly random text does.
const FRAGMENTS = [
  '<', '>', '/', '/>', '</', '<!--', '-->', '<![CDATA[', ']]>', '<?', '?>', '<!DOCTYPE', '<!doctype',
  '<!ELEMENT', '[', ']', '=', '"', "'", '&', '&amp;', '&lt;', '&#', '&#x', ';', 'a', 'b', ':', 'ns:a',
  ' ', '\n', '\r', '\r\n', '\t', '﻿', 'x="1"', '__proto__', 'constructor', '\uD800', '\u0000',
];
const xmlishArb = fc.string({
  unit: fc.oneof(
    { weight: 5, arbitrary: fc.constantFrom(...FRAGMENTS) },
    { weight: 1, arbitrary: fc.string({ unit: 'binary', minLength: 1, maxLength: 1 }) },
  ),
  maxLength: 80,
});

// ── Properties ─────────────────────────────────────────────────────

describe('parseXml fuzzing', () => {
  it('only ever throws XmlParseError on arbitrary strings', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 200 }), s => parsesOrRejects(s)),
      { numRuns: 300 },
    );
  });

  it('only ever throws XmlParseError on XML-like fragment soup, with any options', () => {
    fc.assert(
      fc.property(
        xmlishArb,
        fc.record({
          removeNSPrefix: fc.boolean(),
          maxDepth: fc.integer({ min: 0, max: 5 }),
          attributeNamePrefix: fc.constantFrom('@_', '', '$'),
        }),
        (s, options) => parsesOrRejects(s, options),
      ),
      { numRuns: 1000 },
    );
  });

  it('only ever throws XmlParseError on mutated well-formed documents', () => {
    fc.assert(
      fc.property(
        docArb.map(document),
        fc.array(fc.tuple(fc.nat(), fc.nat({ max: 3 }), fc.constantFrom(...FRAGMENTS)), { minLength: 1, maxLength: 4 }),
        (doc, edits) => {
          let s = doc;
          for (const [pos, del, ins] of edits) {
            const at = pos % (s.length + 1);
            s = s.slice(0, at) + ins + s.slice(at + del);
          }
          parsesOrRejects(s);
          parsesOrRejects(s, { removeNSPrefix: true });
        },
      ),
      { numRuns: 300 },
    );
  });

  it('round-trips generated element trees to the fast-xml-parser object shape', () => {
    fc.assert(
      fc.property(docArb, d => {
        const out = parseXml(document(d));
        const want = nullObject();
        want[d.root.name] = expected(d.root);
        expect(canon(out)).toEqual(canon(want));
      }),
      { numRuns: 400 },
    );
  });

  it('never pollutes Object.prototype, whatever the element and attribute names', () => {
    const before = Object.getOwnPropertyNames(Object.prototype).sort();
    fc.assert(
      fc.property(docArb, fc.constantFrom(...DANGEROUS), (d, name) => {
        // Force a dangerous wrapper around the generated tree, with a payload child.
        const doc = `<${name} ${name}="x"><${name}><polluted>yes</polluted></${name}>${serialize(d.root)}</${name}>`;
        parseXml(doc);
        parseXml(doc, { attributeNamePrefix: '' });
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(before);
      }),
      { numRuns: 200 },
    );
  });

  it('enforces the nesting-depth limit exactly', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 60 }), fc.integer({ min: 0, max: 60 }), (maxDepth, depth) => {
        const doc = '<a>'.repeat(depth) + 'x' + '</a>'.repeat(depth);
        if (depth === 0) {
          expect(() => parseXml(doc, { maxDepth })).toThrow(XmlParseError);
        } else if (depth <= maxDepth) {
          expect(() => parseXml(doc, { maxDepth })).not.toThrow();
        } else {
          expect(() => parseXml(doc, { maxDepth })).toThrow(/nesting deeper/);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('finishes in bounded time on large random input', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...FRAGMENTS), { minLength: 1, maxLength: 20 }),
        fc.integer({ min: 2_000, max: 10_000 }),
        (pattern, reps) => {
          const s = pattern.join('').repeat(reps);
          const t = performance.now();
          parsesOrRejects(s);
          parsesOrRejects('<r>' + s);
          expect(performance.now() - t).toBeLessThan(500);
        },
      ),
      { numRuns: 25 },
    );
  });

  it('parses large well-formed documents in bounded time', () => {
    fc.assert(
      fc.property(elArb, fc.integer({ min: 500, max: 3_000 }), (el, reps) => {
        const s = '<r>' + serialize(el).repeat(reps) + '</r>';
        const t = performance.now();
        parseXml(s);
        expect(performance.now() - t).toBeLessThan(500);
      }),
      { numRuns: 15 },
    );
  });
});
