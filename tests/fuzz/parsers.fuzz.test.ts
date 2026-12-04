/**
 * Property-based fuzzing for raw-text manifest parsers (requirements.txt,
 * go.mod, Gemfile.lock).
 *
 * The public `parse()` entry points swallow every exception and fall back to an
 * empty result, which would also hide crashes. These properties therefore call
 * the format-specific parse methods directly, so a TypeError on hostile input
 * fails the test instead of silently dropping the file's dependencies.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fc from 'fast-check';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PythonParser } from '../../src/parsers/python-parser.js';
import { GoParser } from '../../src/parsers/go-parser.js';
import { RubyParser } from '../../src/parsers/ruby-parser.js';
import type { ParsedResult } from '../../src/types/parser.js';

type RawParse = (filePath: string) => ParsedResult;

let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'sova-fuzz-')); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

const python = new PythonParser();
const go = new GoParser();
const ruby = new RubyParser();

const TARGETS: Array<{ file: string; run: RawParse; fragments: string[] }> = [
  {
    file: 'requirements.txt',
    run: p => (python as unknown as { parseRequirements: RawParse }).parseRequirements(p),
    fragments: ['==', '>=', '~=', '<=', '!=', '>', '<', '=', '[', ']', ';', '#', '-r ', '-e ', 'git+https://',
      ' ', '\n', '\r\n', '\t', 'requests', '2.0', '"', '~', ',', 'python_version', '@', '\\'],
  },
  {
    file: 'go.mod',
    run: p => (go as unknown as { parseGoMod: RawParse }).parseGoMod(p),
    fragments: ['module ', 'go ', 'require ', 'require (', ')', '(', '\n', ' ', '\t', '//', '// indirect',
      'github.com/a/b', 'v1.2.3', '+incompatible', 'replace ', '=>', 'exclude ', '\r\n', 'v', '-'],
  },
  {
    file: 'Gemfile.lock',
    run: p => (ruby as unknown as { parseGemfileLock: RawParse }).parseGemfileLock(p),
    fragments: ['GEM\n', '  GEM\n', '  remote: https://rubygems.org/\n', '    specs:\n', '      ', '        ',
      '    ', '(', ')', '~> ', '>= ', '1.2.3', 'rails', '__proto__', 'constructor', 'toString', '\n', ' ',
      'PLATFORMS\n', 'DEPENDENCIES\n', 'BUNDLED WITH\n', '!', ','],
  },
];

function write(name: string, content: string): string {
  const p = join(dir, name);
  writeFileSync(p, content);
  return p;
}

function assertWellFormed(r: ParsedResult): void {
  expect(Array.isArray(r.dependencies)).toBe(true);
  for (const d of r.dependencies) {
    expect(typeof d.name).toBe('string');
    expect(typeof d.version).toBe('string');
    expect(typeof d.key).toBe('string');
  }
  for (const children of Object.values(r.additionalDependencies ?? {})) {
    for (const c of children) expect(typeof c).toBe('string');
  }
}

describe('raw-text parser fuzzing', () => {
  for (const { file, run, fragments } of TARGETS) {
    const contentArb = fc.oneof(
      { weight: 3, arbitrary: fc.string({ unit: fc.constantFrom(...fragments), maxLength: 60 }) },
      { weight: 1, arbitrary: fc.string({ unit: 'binary', maxLength: 300 }) },
    );

    it(`${file}: never throws and yields well-formed dependencies on arbitrary content`, () => {
      fc.assert(
        fc.property(contentArb, content => {
          assertWellFormed(run(write(file, content)));
        }),
        { numRuns: 150 },
      );
    });

    it(`${file}: bounded time on large repeated-fragment content`, () => {
      fc.assert(
        fc.property(fc.array(fc.constantFrom(...fragments), { minLength: 1, maxLength: 6 }), pattern => {
          const unit = pattern.join('');
          const p = write(file, unit.repeat(Math.ceil(50_000 / unit.length)));
          const t = performance.now();
          run(p);
          expect(performance.now() - t).toBeLessThan(500);
        }),
        { numRuns: 10 },
      );
    });
  }
});

// ── Structured round trips ─────────────────────────────────────────

const pkgNameArb = fc.tuple(
  fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'),
  fc.string({ unit: fc.constantFrom(...'abcxyzABC019_.-'), maxLength: 10 }),
).map(([h, t]) => h + t);
const versionArb = fc.array(fc.nat({ max: 99 }), { minLength: 1, maxLength: 4 }).map(a => a.join('.'));

describe('raw-text parser round trips', () => {
  it('requirements.txt: pinned lines parse back to their name and version', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.tuple(pkgNameArb, fc.constantFrom('==', '>=', '<=', '~=', '!='), versionArb), {
          selector: ([n]) => n, maxLength: 8,
        }),
        fc.constantFrom('\n', '\r\n'),
        (reqs, eol) => {
          const content = ['# comment', ...reqs.map(([n, op, v]) => `${n}${op}${v}  # pinned`), '-r other.txt', '']
            .join(eol);
          const r = (python as unknown as { parseRequirements: RawParse })
            .parseRequirements(write('requirements.txt', content));
          expect(r.dependencies.map(d => [d.name, d.version])).toEqual(reqs.map(([n, , v]) => [n, v]));
        },
      ),
      { numRuns: 100 },
    );
  });

  it('go.mod: require-block and single-line requires parse back to module and version', () => {
    const modArb = fc.tuple(pkgNameArb, pkgNameArb).map(([a, b]) => `github.com/${a}/${b}`);
    fc.assert(
      fc.property(
        fc.array(fc.tuple(modArb, versionArb, fc.boolean()), { maxLength: 6 }),
        fc.option(fc.tuple(modArb, versionArb), { nil: undefined }),
        (block, single) => {
          const lines = ['module example.com/app', '', 'go 1.22', ''];
          if (single) lines.push(`require ${single[0]} v${single[1]}`);
          lines.push('require (', ...block.map(([m, v, ind]) => `\t${m} v${v}${ind ? ' // indirect' : ''}`), ')');
          const r = (go as unknown as { parseGoMod: RawParse }).parseGoMod(write('go.mod', lines.join('\n')));
          const want = [...(single ? [single] : []), ...block.map(([m, v]) => [m, v])];
          expect(r.dependencies.map(d => [d.name, d.version])).toEqual(want);
          expect(r.projectName).toBe('example.com/app');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('Gemfile.lock: child edges resolve only to versions present in the lockfile', () => {
    // Gem names include Object.prototype member names: a child named
    // `constructor` with no matching spec must keep its own constraint version,
    // not resolve to an inherited function.
    const gemNameArb = fc.oneof(
      pkgNameArb,
      fc.constantFrom('constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__', 'isPrototypeOf'),
    );
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.record({
            name: gemNameArb,
            version: versionArb,
            children: fc.array(fc.tuple(gemNameArb, fc.option(versionArb, { nil: undefined })), { maxLength: 3 }),
          }),
          { selector: g => g.name.toLowerCase(), maxLength: 5 },
        ),
        gems => {
          const lines = ['GEM', '  remote: https://rubygems.org/', '    specs:'];
          for (const g of gems) {
            lines.push(`      ${g.name} (${g.version})`);
            for (const [c, v] of g.children) lines.push(v ? `        ${c} (>= ${v})` : `        ${c}`);
          }
          lines.push('', 'PLATFORMS', '  ruby', '');
          const r = (ruby as unknown as { parseGemfileLock: RawParse })
            .parseGemfileLock(write('Gemfile.lock', lines.join('\n')));

          expect(r.dependencies.map(d => [d.name, d.version])).toEqual(gems.map(g => [g.name, g.version]));

          const resolved = new Map(gems.map(g => [g.name.toLowerCase(), g.version]));
          for (const g of gems) {
            const key = `${g.name}_:_${g.version}`;
            const want = g.children.map(([c, v]) => `${c}_:_${resolved.get(c.toLowerCase()) ?? v ?? ''}`);
            expect(r.additionalDependencies?.[key] ?? []).toEqual(want);
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});

// Regression: counterexamples found by the Gemfile.lock property above. A child
// gem named after an Object.prototype member, with no spec of its own, used to
// resolve to the inherited member (e.g. `constructor_:_functionObject(){[nativecode]}`).
describe('Gemfile.lock prototype-member gem names (regression)', () => {
  const parseLock = (body: string) => (ruby as unknown as { parseGemfileLock: RawParse })
    .parseGemfileLock(write('Gemfile.lock', `GEM\n  remote: https://rubygems.org/\n    specs:\n${body}\nPLATFORMS\n  ruby\n`));

  it('keeps an unresolved `constructor` child at its own version', () => {
    const r = parseLock('      a (0)\n        constructor\n');
    expect(r.additionalDependencies).toEqual({ 'a_:_0': ['constructor_:_'] });
  });

  it('keeps an unresolved `__proto__` child at its own version', () => {
    const r = parseLock('      constructor (0)\n        __proto__ (>= 1.2)\n');
    expect(r.additionalDependencies).toEqual({ 'constructor_:_0': ['__proto___:_1.2'] });
  });

  it('still resolves a prototype-member child to its locked spec', () => {
    const r = parseLock('      a (1.0)\n        toString (>= 0.1)\n      toString (2.5)\n');
    expect(r.additionalDependencies).toEqual({ 'a_:_1.0': ['toString_:_2.5'] });
  });
});
