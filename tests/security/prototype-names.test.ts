/**
 * Package, property and ARG names come from untrusted manifests. Names that
 * match Object.prototype members (constructor, toString, hasOwnProperty,
 * __proto__) must be treated as ordinary names: never resolved to inherited
 * members, and never able to change an object's prototype.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ParsedResult } from '../../src/types/parser.js';
import { RustParser } from '../../src/parsers/rust-parser.js';
import { PhpParser } from '../../src/parsers/php-parser.js';
import { DartParser } from '../../src/parsers/dart-parser.js';
import { CocoaParser } from '../../src/parsers/cocoa-parser.js';
import { JuliaParser } from '../../src/parsers/julia-parser.js';
import { JavaScriptParser } from '../../src/parsers/javascript-parser.js';
import { PythonParser } from '../../src/parsers/python-parser.js';
import { DotNetParser } from '../../src/parsers/dotnet-parser.js';
import { JavaParser } from '../../src/parsers/java-parser.js';
import { DockerParser } from '../../src/parsers/docker-parser.js';

const dir = mkdtempSync(join(tmpdir(), 'sova-proto-names-'));

async function parse(
  parser: { parse(lang: string, path: string): Promise<ParsedResult> },
  lang: string,
  file: string,
  body: string,
): Promise<ParsedResult> {
  const sub = mkdtempSync(join(dir, `${lang}-`));
  const p = join(sub, file);
  writeFileSync(p, body);
  return parser.parse(lang, p);
}

/** No inherited function source or prototype object may leak into the output. */
function expectClean(r: ParsedResult): void {
  const text = JSON.stringify(r);
  expect(text).not.toMatch(/native\s*code|function\s*\w*\(/i);
  expect(text).not.toContain('[object Object]');
  expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
}

const edges = (r: ParsedResult) => Object.values(r.additionalDependencies).flat().sort();

describe('prototype-named packages in lockfiles', () => {
  it('Cargo.lock', async () => {
    const r = await parse(new RustParser(), 'rust', 'Cargo.lock', [
      'version = 3', '',
      '[[package]]', 'name = "app"', 'version = "0.1.0"', 'dependencies = ["constructor", "toString"]', '',
      '[[package]]', 'name = "constructor"', 'version = "1.2.3"', '',
    ].join('\n'));
    expectClean(r);
    // constructor resolves to its own entry; toString has none and is dropped
    expect(edges(r)).toEqual(['constructor_:_1.2.3']);
  });

  it('composer.lock', async () => {
    const r = await parse(new PhpParser(), 'php', 'composer.lock', JSON.stringify({
      packages: [
        { name: 'a/app', version: '1.0.0', require: { constructor: '^1', hasOwnProperty: '*' } },
      ],
      'packages-dev': [],
    }));
    expectClean(r);
    for (const e of edges(r)) expect(e).toMatch(/^(constructor|hasOwnProperty)_:_/);
  });

  it('pubspec.lock', async () => {
    const r = await parse(new DartParser(), 'dart', 'pubspec.lock', [
      'packages:',
      '  constructor:', '    dependency: "direct main"', '    version: "1.0.0"',
      '  toString:', '    dependency: transitive', '    version: "2.0.0"',
      '',
    ].join('\n'));
    expectClean(r);
    expect(r.dependencies.map(d => d.key).sort()).toEqual(['constructor_:_1.0.0', 'toString_:_2.0.0']);
  });

  it('Podfile.lock', async () => {
    const r = await parse(new CocoaParser(), 'cocoa', 'Podfile.lock', [
      'PODS:',
      '  - App (1.0.0):', '    - constructor', '    - toString (~> 2.0)',
      '  - constructor (3.1.0)', '',
      'DEPENDENCIES:', '  - App', '',
      'COCOAPODS: 1.15.2', '',
    ].join('\n'));
    expectClean(r);
    expect(edges(r)).toEqual(expect.arrayContaining(['constructor_:_3.1.0']));
  });

  it('Manifest.toml', async () => {
    const r = await parse(new JuliaParser(), 'julia', 'Manifest.toml', [
      'julia_version = "1.11.1"', 'manifest_format = "2.0"', '',
      '[[deps.App]]', 'deps = ["constructor", "toString"]', 'uuid = "00000000-0000-0000-0000-000000000001"', 'version = "1.0.0"', '',
    ].join('\n'));
    expectClean(r);
  });

  it('package-lock.json (v1 and v3)', async () => {
    const js = new JavaScriptParser();
    const v1 = await parse(js, 'javascript', 'package-lock.json', JSON.stringify({
      name: 'app', version: '1.0.0', lockfileVersion: 1,
      dependencies: { app: { version: '1.0.0', requires: { constructor: '^1.0.0', toString: '*' } } },
    }));
    expectClean(v1);
    const v3 = await parse(js, 'javascript', 'package-lock.json', JSON.stringify({
      name: 'app', version: '1.0.0', lockfileVersion: 3,
      packages: {
        '': { name: 'app', version: '1.0.0', dependencies: { constructor: '^1.0.0' } },
        'node_modules/app2': { version: '1.0.0', dependencies: { constructor: '^1', toString: '*' } },
      },
    }));
    expectClean(v3);
  });

  it('poetry.lock and uv.lock', async () => {
    const py = new PythonParser();
    const poetry = await parse(py, 'python', 'poetry.lock', [
      '[[package]]', 'name = "app"', 'version = "1.0.0"', '',
      '[package.dependencies]', 'constructor = ">=1"', 'toString = "*"', '',
    ].join('\n'));
    expectClean(poetry);
    const uv = await parse(py, 'python', 'uv.lock', [
      'version = 1', '',
      '[[package]]', 'name = "app"', 'version = "1.0.0"',
      'dependencies = [{ name = "constructor" }, { name = "toString" }]', '',
      '[[package]]', 'name = "constructor"', 'version = "1.2.3"', '',
    ].join('\n'));
    expectClean(uv);
    expect(edges(uv)).toEqual(['constructor_:_1.2.3']);
  });

  it('packages.lock.json', async () => {
    const r = await parse(new DotNetParser(), 'dotNet', 'packages.lock.json', JSON.stringify({
      version: 1,
      dependencies: { 'net8.0': { App: { type: 'Direct', resolved: '1.0.0', dependencies: { constructor: '1.0.0', toString: '2.0.0' } } } },
    }));
    expectClean(r);
  });
});

describe('prototype-named properties and build args', () => {
  it('MSBuild $(constructor) property references', async () => {
    const r = await parse(new DotNetParser(), 'dotNet', 'App.csproj',
      '<Project><ItemGroup><PackageReference Include="Pkg" Version="$(constructor)" /></ItemGroup></Project>');
    expectClean(r);
  });

  it('Maven ${constructor} property references', async () => {
    const r = await parse(new JavaParser(), 'java', 'pom.xml', [
      '<project><groupId>g</groupId><artifactId>a</artifactId><version>1</version>',
      '<dependencies><dependency><groupId>x</groupId><artifactId>y</artifactId>',
      '<version>${constructor}</version></dependency></dependencies></project>',
    ].join(''));
    expectClean(r);
  });

  it('Dockerfile ${constructor} and __proto__ ARGs', async () => {
    const r = await parse(new DockerParser(), 'docker', 'Dockerfile',
      'ARG __proto__=polluted\nFROM node:${constructor}\nFROM python:${__proto__}\n');
    expectClean(r);
    expect(r.dependencies.map(d => d.key)).toContain('python_:_polluted');
  });
});
