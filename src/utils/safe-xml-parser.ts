/**
 * safe-xml-parser - XML parsing for manifest files, with safe defaults.
 *
 * Backed by the in-house reader in ./xml.ts (no third-party XML dependency).
 * DTDs are never processed, so there is no XXE or entity-expansion path, and
 * values are always strings (no numeric coercion of versions such as "2.0").
 */

import { parseXml, type XmlObject, type XmlReadOptions } from './xml.js';

export type SafeXmlOptions = Pick<XmlReadOptions, 'attributeNamePrefix' | 'removeNSPrefix' | 'isArray'>;

export interface SafeXmlParser {
  /** Parse a document. Throws on malformed input. */
  parse(content: string): XmlObject;
}

/**
 * Create a parser with safe defaults. Attributes are exposed as `@_name` keys
 * unless `attributeNamePrefix` says otherwise.
 */
export function createSafeXmlParser(options: SafeXmlOptions = {}): SafeXmlParser {
  return {
    parse: (content: string) => parseXml(content, options),
  };
}
