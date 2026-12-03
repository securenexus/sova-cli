/**
 * Minimal, hardened XML reader for dependency manifests (pom.xml, *.csproj,
 * packages.config, *.nuspec). Replaces fast-xml-parser.
 *
 * Output shape follows fast-xml-parser's object model so callers can walk it
 * the same way:
 *   - an element with neither attributes nor child elements → its trimmed text
 *   - otherwise → an object holding `<prefix>attr` keys, child element keys and,
 *     when non-empty, a `#text` key
 *   - a child name seen more than once, or for which `isArray(name)` is true,
 *     → an array
 *
 * Deliberate differences from fast-xml-parser defaults:
 *   - Values are ALWAYS strings. fast-xml-parser coerced numeric-looking text,
 *     so `<version>2.0</version>` became 2 and `1.10` became 1.1 — wrong
 *     versions in the SBOM.
 *   - The five predefined XML entities and numeric character references are
 *     decoded. Nothing else: DOCTYPE declarations are skipped unread, so there
 *     is no external-entity (XXE) or entity-expansion ("billion laughs") path.
 *   - Result objects have a null prototype, so element or attribute names such
 *     as `__proto__` or `constructor` are plain keys, never prototype access.
 *
 * Safety properties: a single forward pass with an explicit stack (no
 * recursion), every lookahead is a bounded `indexOf` that fails the whole parse
 * when it misses (so malformed input is rejected in linear time), plus limits
 * on nesting depth and input size.
 */

export type XmlValue = string | XmlObject | XmlValue[];
export interface XmlObject {
  [key: string]: XmlValue;
}

export interface XmlReadOptions {
  /** Prefix for attribute keys. Default `@_`. */
  attributeNamePrefix?: string;
  /** Strip `ns:` prefixes from element and attribute names; drop `xmlns` attributes. */
  removeNSPrefix?: boolean;
  /** Force these element names to always be arrays. */
  isArray?: (name: string) => boolean;
  /** Maximum element nesting depth. Default 256. */
  maxDepth?: number;
  /** Maximum input length in characters. Default 32 MiB. */
  maxLength?: number;
}

export class XmlParseError extends Error {
  constructor(message: string, readonly position: number) {
    super(`${message} (at offset ${position})`);
    this.name = 'XmlParseError';
  }
}

const TEXT_KEY = '#text';
const DEFAULT_MAX_DEPTH = 256;
const DEFAULT_MAX_LENGTH = 32 * 1024 * 1024;

const PREDEFINED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** Decode predefined entities and numeric character references; leave anything else verbatim. */
function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]{2,4});/g, (whole, ref: string) => {
    if (ref[0] !== '#') return PREDEFINED[ref] ?? whole;
    const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    const valid = code === 0x9 || code === 0xa || code === 0xd
      || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd)
      || (code >= 0x10000 && code <= 0x10ffff);
    return valid ? String.fromCodePoint(code) : whole;
  });
}

function isNameStart(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 /* _ */ || c === 58 /* : */ || c > 127;
}

function isNameChar(c: number): boolean {
  return isNameStart(c) || (c >= 48 && c <= 57) || c === 45 /* - */ || c === 46 /* . */;
}

function isSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13;
}

function localName(name: string): string {
  const i = name.indexOf(':');
  return i === -1 ? name : name.slice(i + 1);
}

interface Frame {
  name: string;
  obj: XmlObject;
  text: string;
  hasChildOrAttr: boolean;
}

function newObject(): XmlObject {
  return Object.create(null) as XmlObject;
}

function addChild(parent: XmlObject, key: string, value: XmlValue, forceArray: boolean): void {
  const existing = Object.prototype.hasOwnProperty.call(parent, key) ? parent[key] : undefined;
  if (existing === undefined) {
    parent[key] = forceArray ? [value] : value;
  } else if (Array.isArray(existing)) {
    existing.push(value);
  } else {
    parent[key] = [existing, value];
  }
}

/** Finish an element: collapse to its text when it has no attributes or children. */
function finishFrame(frame: Frame): XmlValue {
  const text = frame.text.trim();
  if (!frame.hasChildOrAttr) return text;
  if (text) frame.obj[TEXT_KEY] = text;
  return frame.obj;
}

/**
 * Parse an XML document into fast-xml-parser-shaped objects.
 * Throws XmlParseError on malformed input or when a limit is exceeded.
 */
export function parseXml(input: string, options: XmlReadOptions = {}): XmlObject {
  const prefix = options.attributeNamePrefix ?? '@_';
  const stripNs = options.removeNSPrefix === true;
  const isArray = options.isArray ?? (() => false);
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxLength = options.maxLength ?? DEFAULT_MAX_LENGTH;

  if (input.length > maxLength) throw new XmlParseError(`input exceeds ${maxLength} characters`, 0);

  // Drop a BOM; normalise line endings to \n as XML 1.0 §2.11 requires.
  const s = (input.charCodeAt(0) === 0xfeff ? input.slice(1) : input).replace(/\r\n?/g, '\n');
  const n = s.length;
  const root: Frame = { name: '', obj: newObject(), text: '', hasChildOrAttr: true };
  const stack: Frame[] = [root];
  let sawRoot = false;
  let sawDoctype = false;
  let i = 0;

  const expectClose = (from: number, token: string, what: string): number => {
    const end = s.indexOf(token, from);
    if (end === -1) throw new XmlParseError(`unterminated ${what}`, from);
    return end;
  };

  while (i < n) {
    const lt = s.indexOf('<', i);
    const top = stack[stack.length - 1];

    // Character data up to the next markup.
    const textEnd = lt === -1 ? n : lt;
    if (textEnd > i) {
      if (stack.length === 1) {
        if (s.slice(i, textEnd).trim()) throw new XmlParseError('text outside the root element', i);
      } else {
        top.text += decodeEntities(s.slice(i, textEnd));
      }
    }
    if (lt === -1) break;
    i = lt;

    if (s.startsWith('<!--', i)) {
      i = expectClose(i + 4, '-->', 'comment') + 3;
      continue;
    }
    if (s.startsWith('<![CDATA[', i)) {
      const end = expectClose(i + 9, ']]>', 'CDATA section');
      if (stack.length === 1) throw new XmlParseError('CDATA outside the root element', i);
      top.text += s.slice(i + 9, end);
      i = end + 3;
      continue;
    }
    if (s.startsWith('<?', i)) {
      i = expectClose(i + 2, '?>', 'processing instruction') + 2;
      continue;
    }
    if (s.startsWith('<!DOCTYPE', i) || s.startsWith('<!doctype', i)) {
      // Skipped, never interpreted: no entity definitions are ever honoured.
      // At most one, and only in the prolog, so repeated declarations cannot
      // force repeated scans.
      if (sawDoctype || sawRoot) throw new XmlParseError('DOCTYPE outside the prolog', i);
      sawDoctype = true;
      const gt = expectClose(i, '>', 'DOCTYPE');
      const bracket = s.slice(i, gt).indexOf('[');
      const from = bracket === -1 ? i : expectClose(i + bracket, ']', 'DOCTYPE internal subset');
      i = expectClose(from, '>', 'DOCTYPE') + 1;
      continue;
    }
    if (s.startsWith('<!', i)) throw new XmlParseError('unsupported markup declaration', i);

    // Closing tag.
    if (s.charCodeAt(i + 1) === 47 /* / */) {
      const gt = expectClose(i + 2, '>', 'closing tag');
      const name = s.slice(i + 2, gt).trim();
      if (stack.length === 1 || name !== top.name) {
        throw new XmlParseError(`unexpected closing tag </${name}>`, i);
      }
      stack.pop();
      const key = stripNs ? localName(name) : name;
      addChild(stack[stack.length - 1].obj, key, finishFrame(top), isArray(key));
      i = gt + 1;
      continue;
    }

    // Opening or self-closing tag.
    let p = i + 1;
    if (!isNameStart(s.charCodeAt(p))) throw new XmlParseError('invalid tag name', p);
    while (p < n && isNameChar(s.charCodeAt(p))) p++;
    const name = s.slice(i + 1, p);
    if (stack.length === 1 && sawRoot) throw new XmlParseError('more than one root element', i);

    const frame: Frame = { name, obj: newObject(), text: '', hasChildOrAttr: false };
    let selfClosing = false;

    for (;;) {
      while (p < n && isSpace(s.charCodeAt(p))) p++;
      if (p >= n) throw new XmlParseError(`unterminated tag <${name}>`, i);
      const c = s.charCodeAt(p);
      if (c === 62 /* > */) { p++; break; }
      if (c === 47 /* / */) {
        if (s.charCodeAt(p + 1) !== 62) throw new XmlParseError(`malformed tag <${name}>`, p);
        selfClosing = true;
        p += 2;
        break;
      }
      if (!isNameStart(c)) throw new XmlParseError(`invalid attribute in <${name}>`, p);
      const aStart = p;
      while (p < n && isNameChar(s.charCodeAt(p))) p++;
      const attr = s.slice(aStart, p);
      while (p < n && isSpace(s.charCodeAt(p))) p++;
      if (s.charCodeAt(p) !== 61 /* = */) throw new XmlParseError(`attribute ${attr} has no value`, p);
      p++;
      while (p < n && isSpace(s.charCodeAt(p))) p++;
      const q = s.charCodeAt(p);
      if (q !== 34 && q !== 39) throw new XmlParseError(`attribute ${attr} value is not quoted`, p);
      const vEnd = s.indexOf(q === 34 ? '"' : "'", p + 1);
      if (vEnd === -1) throw new XmlParseError(`unterminated value for attribute ${attr}`, p);
      const value = s.slice(p + 1, vEnd);
      if (value.includes('<')) throw new XmlParseError(`'<' in value of attribute ${attr}`, p);
      p = vEnd + 1;

      if (stripNs && (attr === 'xmlns' || attr.startsWith('xmlns:'))) continue;
      const key = prefix + (stripNs ? localName(attr) : attr);
      frame.obj[key] = decodeEntities(value).trim();
      frame.hasChildOrAttr = true;
    }

    top.hasChildOrAttr = true;
    if (stack.length === 1) sawRoot = true;

    if (selfClosing) {
      const key = stripNs ? localName(name) : name;
      addChild(top.obj, key, finishFrame(frame), isArray(key));
    } else {
      if (stack.length > maxDepth) throw new XmlParseError(`nesting deeper than ${maxDepth}`, i);
      stack.push(frame);
    }
    i = p;
  }

  if (stack.length > 1) {
    throw new XmlParseError(`unclosed element <${stack[stack.length - 1].name}>`, n);
  }
  if (!sawRoot) throw new XmlParseError('no root element', 0);
  return root.obj;
}
