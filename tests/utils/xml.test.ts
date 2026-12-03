import { describe, it, expect } from 'vitest';
import { parseXml, XmlParseError, type XmlObject } from '../../src/utils/xml.js';
import { createSafeXmlParser } from '../../src/utils/safe-xml-parser.js';

/** Plain-object view for deep equality (results have a null prototype). */
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
const xml = (s: string, o = {}) => plain(parseXml(s, o));

describe('parseXml: object model', () => {
  it('collapses text-only elements to strings and keeps every value a string', () => {
    expect(xml('<p><version>2.0</version><n>1.10</n><z>007</z><b>true</b></p>')).toEqual({
      p: { version: '2.0', n: '1.10', z: '007', b: 'true' },
    });
  });

  it('exposes attributes with the default @_ prefix, and #text alongside', () => {
    expect(xml('<r><t k="1" j=\'2\'>txt</t></r>')).toEqual({ r: { t: { '@_k': '1', '@_j': '2', '#text': 'txt' } } });
  });

  it('honours a custom attribute prefix', () => {
    expect(xml('<r a="1"/>', { attributeNamePrefix: '$' })).toEqual({ r: { $a: '1' } });
  });

  it('turns repeated children into arrays and honours isArray', () => {
    expect(xml('<r><d>a</d><d>b</d><e>x</e></r>')).toEqual({ r: { d: ['a', 'b'], e: 'x' } });
    expect(xml('<r><e>x</e></r>', { isArray: (n: string) => n === 'e' })).toEqual({ r: { e: ['x'] } });
  });

  it('renders empty and self-closing elements as empty strings', () => {
    expect(xml('<r><a></a><b/><c   /></r>')).toEqual({ r: { a: '', b: '', c: '' } });
  });

  it('trims text and attribute values', () => {
    expect(xml('<r a="  1.0 "><v>\n   3.1  \n</v></r>')).toEqual({ r: { '@_a': '1.0', v: '3.1' } });
  });

  it('keeps mixed text next to child elements as #text', () => {
    expect(xml('<r>hello <b>x</b> world</r>')).toEqual({ r: { b: 'x', '#text': 'hello  world' } });
  });

  it('strips namespace prefixes and xmlns attributes when asked', () => {
    const doc = '<m:project xmlns:m="urn:x" xmlns="urn:y" m:attr="v"><m:dep>a</m:dep></m:project>';
    expect(xml(doc, { removeNSPrefix: true })).toEqual({ project: { '@_attr': 'v', dep: 'a' } });
    expect(xml(doc)).toMatchObject({ 'm:project': { '@_xmlns:m': 'urn:x', 'm:dep': 'a' } });
  });

  it('skips the XML declaration, processing instructions and comments', () => {
    expect(xml('<?xml version="1.0" encoding="utf-8"?>\n<!-- c --><r><?pi x?><!-- <a>ignored</a> --><a>1</a></r><!-- end -->'))
      .toEqual({ r: { a: '1' } });
  });

  it('reads CDATA verbatim', () => {
    expect(xml('<r><s><![CDATA[a < b && <c/>]]></s></r>')).toEqual({ r: { s: 'a < b && <c/>' } });
  });

  it('normalises CRLF and lone CR to LF and drops a BOM', () => {
    expect(xml('﻿<r><a>x\r\ny\rz</a></r>')).toEqual({ r: { a: 'x\ny\nz' } });
  });

  it('allows whitespace in closing tags', () => {
    expect(xml('<r><a>1</a  ></r >')).toEqual({ r: { a: '1' } });
  });
});

describe('parseXml: entities', () => {
  it('decodes the five predefined entities in text and attributes', () => {
    expect(xml('<r a="&lt;&gt;&amp;&quot;&apos;">&lt;&gt;&amp;&quot;&apos;</r>')).toEqual({
      r: { '@_a': '<>&"\'', '#text': '<>&"\'' },
    });
  });

  it('decodes valid numeric character references', () => {
    expect(xml('<r>Rafa&#322; &#x1F600; &#65;</r>')).toEqual({ r: 'Rafał 😀 A' });
  });

  it('leaves invalid references and unknown entities verbatim', () => {
    expect(xml('<r>&#0; &#xD800; &#x110000; &nbsp; &bogus; & alone</r>')).toEqual({
      r: '&#0; &#xD800; &#x110000; &nbsp; &bogus; & alone',
    });
  });

  it('does not double-decode', () => {
    expect(xml('<r>&amp;lt;</r>')).toEqual({ r: '&lt;' });
  });
});

describe('parseXml: security', () => {
  it('never resolves external entities (XXE)', () => {
    const doc = '<?xml version="1.0"?><!DOCTYPE r [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><r>&xxe;</r>';
    expect(xml(doc)).toEqual({ r: '&xxe;' });
  });

  it('never expands internal entities (billion laughs)', () => {
    const defs = Array.from({ length: 10 }, (_, i) =>
      `<!ENTITY l${i + 1} "${`&l${i};`.repeat(10)}">`).join('');
    const doc = `<!DOCTYPE r [<!ENTITY l0 "lol">${defs}]><r>&l10;</r>`;
    const t = performance.now();
    expect(xml(doc)).toEqual({ r: '&l10;' });
    expect(performance.now() - t).toBeLessThan(100);
  });

  it('allows a single DOCTYPE, and only in the prolog', () => {
    expect(xml('<!DOCTYPE r><r/>')).toEqual({ r: '' });
    expect(() => parseXml('<!DOCTYPE r><!DOCTYPE r><r/>')).toThrow(XmlParseError);
    expect(() => parseXml('<r/><!DOCTYPE r>')).toThrow(XmlParseError);
  });

  it('treats prototype-sensitive names as plain keys', () => {
    const r = parseXml('<__proto__ constructor="c"><constructor>x</constructor><toString>y</toString><__proto__>z</__proto__></__proto__>');
    expect(Object.getPrototypeOf(r)).toBeNull();
    const inner = r['__proto__'] as XmlObject;
    expect(Object.getPrototypeOf(inner)).toBeNull();
    expect(inner['@_constructor']).toBe('c');
    expect(inner['constructor']).toBe('x');
    expect(inner['toString']).toBe('y');
    expect(inner['__proto__']).toBe('z');
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('enforces the depth limit without recursion', () => {
    const deep = (d: number) => '<a>'.repeat(d) + '</a>'.repeat(d);
    expect(() => parseXml(deep(300))).toThrow(/nesting deeper than 256/);
    expect(() => parseXml(deep(50), { maxDepth: 50 })).not.toThrow();
    expect(() => parseXml(deep(100_000), { maxDepth: 200_000 })).not.toThrow();
  });

  it('enforces the size limit', () => {
    expect(() => parseXml('<r>' + 'x'.repeat(100) + '</r>', { maxLength: 50 })).toThrow(/exceeds 50/);
  });
});

describe('parseXml: malformed input is rejected', () => {
  const bad: Array<[string, RegExp]> = [
    ['', /no root element/],
    ['   ', /no root element/],
    ['text', /text outside the root/],
    ['<a>', /unclosed element <a>/],
    ['<a></b>', /unexpected closing tag <\/b>/],
    ['</a>', /unexpected closing tag/],
    ['<a/><b/>', /more than one root/],
    ['<a/>tail', /text outside the root/],
    ['<a', /unterminated tag/],
    ['<a b>', /attribute b has no value/],
    ['<a b=c>', /not quoted/],
    ['<a b="c>', /unterminated value/],
    ['<a b="<">', /'<' in value/],
    ['<a / >', /malformed tag/],
    ['<1a/>', /invalid tag name/],
    ['<a 1b="x"/>', /invalid attribute/],
    ['<a><!-- x </a>', /unterminated comment/],
    ['<a><![CDATA[x</a>', /unterminated CDATA/],
    ['<a><?pi </a>', /unterminated processing instruction/],
    ['<!DOCTYPE a [<!ENTITY x "y">', /unterminated DOCTYPE/],
    ['<a><!ELEMENT x></a>', /unsupported markup declaration/],
    ['<![CDATA[x]]><a/>', /CDATA outside the root/],
  ];
  for (const [input, err] of bad) {
    it(JSON.stringify(input), () => {
      expect(() => parseXml(input)).toThrow(XmlParseError);
      expect(() => parseXml(input)).toThrow(err);
    });
  }

  it('reports the offset', () => {
    try {
      parseXml('<a></b>');
    } catch (e) {
      expect((e as XmlParseError).position).toBe(3);
    }
  });
});

describe('parseXml: linear time on adversarial input', () => {
  const N = 200_000;
  const cases: Record<string, string> = {
    unterminatedComments: '<a>' + '<!--'.repeat(N / 4),
    unterminatedCdata: '<a>' + '<![CDATA['.repeat(N / 9),
    unterminatedPi: '<a>' + '<?'.repeat(N / 2),
    manyOpenTags: '<a ' + 'b="1" '.repeat(N / 6),
    manyLt: '<a>' + '<'.repeat(N),
    manyAmp: '<a>' + '&amp'.repeat(N / 4) + '</a>',
    manyEntities: '<a>' + '&amp;'.repeat(N / 5) + '</a>',
    manyClosers: '<a>' + '</'.repeat(N / 2),
    wideSiblings: '<a>' + '<b/>'.repeat(N / 4) + '</a>',
    wideRepeatedText: '<a>' + '<b>x</b>'.repeat(N / 8) + '</a>',
    longAttr: `<a b="${'x'.repeat(N)}"/>`,
    longText: `<a>${' \n'.repeat(N / 2)}x</a>`,
    crlf: '<a>' + '\r\n'.repeat(N / 2) + '</a>',
    doctypeBrackets: '<!DOCTYPE a ' + '['.repeat(N),
  };
  for (const [name, input] of Object.entries(cases)) {
    it(name, () => {
      const t = performance.now();
      try {
        parseXml(input, { maxDepth: N });
      } catch (e) {
        expect(e).toBeInstanceOf(XmlParseError);
      }
      expect(performance.now() - t).toBeLessThan(250);
    });
  }
});

describe('createSafeXmlParser', () => {
  it('wraps parseXml with the given options', () => {
    const p = createSafeXmlParser({ removeNSPrefix: true, isArray: (n) => n === 'dependency' });
    expect(plain(p.parse('<x:project xmlns:x="u"><x:dependency>a</x:dependency></x:project>')))
      .toEqual({ project: { dependency: ['a'] } });
  });

  it('throws on malformed input so callers can fall back', () => {
    expect(() => createSafeXmlParser().parse('<a>')).toThrow(XmlParseError);
  });
});
