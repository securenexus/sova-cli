/**
 * Property-based fuzzing for the security signal detectors (src/security/signals).
 *
 * Detectors run regexes over arbitrary repository files, so on any content they
 * must not throw and must finish within a time bound (a ReDoS guard that
 * complements the fixed adversarial inputs in tests/security/redos.test.ts).
 * `isPipedRemoteExec` is checked against a reference oracle on generated
 * `curl|wget ... | [sudo] sh` command lines.
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { ISignalDetector } from '../../src/security/types.js';
import { indentOf, isPipedRemoteExec, splitLines } from '../../src/security/signals/shell-pipe.js';
import {
  detectGitUrlDependency,
  detectHardcodedSecrets,
  detectObfuscationInScript,
  detectUrlDependency,
  detectWildcardVersion,
} from '../../src/security/signals/base-signals.js';

const SIGNALS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../src/security/signals');
const BUDGET_MS = 250;

async function loadDetectors(): Promise<ISignalDetector[]> {
  const out: ISignalDetector[] = [];
  for (const f of readdirSync(SIGNALS_DIR).filter(n => n.endsWith('-signals.ts'))) {
    const mod = await import(join(SIGNALS_DIR, f)) as Record<string, unknown>;
    for (const v of Object.values(mod)) {
      if (typeof v === 'function' && typeof (v as { prototype?: { detect?: unknown } }).prototype?.detect === 'function') {
        out.push(new (v as new () => ISignalDetector)());
      }
    }
  }
  return out;
}

/** One file name per ecosystem so each detector's routing reaches its regexes. */
const FILE_NAMES = [
  'Dockerfile', 'app.dockerfile', 'docker-compose.yml', '.github/workflows/ci.yml', 'action.yml',
  'pom.xml', 'build.gradle', 'build.gradle.kts', 'Makefile.PL', 'rebar.config', 'Project.toml',
  'DESCRIPTION', 'package.json', 'setup.py', 'pyproject.toml', 'requirements.txt', 'Gemfile',
  'x.gemspec', 'Cargo.toml', 'build.rs', 'go.mod', 'x.csproj', 'composer.json', 'main.tf', 'Podfile',
  'Package.swift', 'pubspec.yaml', 'mix.exs', 'x.cabal', 'build.sbt', 'x.opam', 'CMakeLists.txt',
  'conanfile.py', 'haxelib.json', 'App.java', 'app.js', 'app.py', 'main.go', 'x.php', 'x.rb',
];

// Fragments that matter to the detectors: manifest keys, shell syntax, URLs,
// secret look-alikes, quotes, brackets and whitespace runs.
const FRAGMENTS = [
  'curl ', 'wget ', '| sh', '|bash', '| sudo -E bash', 'RUN ', 'run: ', 'run: |\n', '  ', '\n', '\r\n',
  '\t', '\\\n', 'uses: ', '@main', '@v1', 'git+https://', 'https://', 'http://x', 'eval(', 'exec(',
  'base64', 'process.env', 'os.system', 'subprocess', 'AKIA', 'ABCDEFGHIJKLMNOP', 'eyJ', 'abcdefghijk.',
  '-----BEGIN PRIVATE KEY-----', 'PASSWORD="', 'TOKEN = \'', '"', "'", '{', '}', '[', ']', '(', ')',
  '<', '>', '</', '<repository>', '<url>', '"scripts": {', '"postinstall": "', '"preinstall":',
  'dependencies', '= "*"', 'latest', 'source = ', 'git = "', 'path = ', 'require ', 'gem ', 'pod ',
  'FROM ', 'ADD ', 'COPY ', ':latest', '${{', '}}', 'pull_request_target', 'permissions: write-all',
  '#', '//', '/*', '*/', ';', '&&', '$(', '`', '=', ':', ',', 'a', 'x', '0', '.', '-', '_', 'é',
];
const contentArb = fc.oneof(
  { weight: 4, arbitrary: fc.string({ unit: fc.constantFrom(...FRAGMENTS), maxLength: 60 }) },
  { weight: 1, arbitrary: fc.string({ unit: 'binary', maxLength: 200 }) },
);

function timed<T>(fn: () => T): [T, number] {
  const t = performance.now();
  const r = fn();
  return [r, performance.now() - t];
}

describe('security signal detectors fuzzing', async () => {
  const detectors = await loadDetectors();

  it('loads every detector', () => {
    expect(detectors.length).toBeGreaterThanOrEqual(20);
  });

  it('never throw and always return a signal array, on any content and file name', () => {
    fc.assert(
      fc.property(fc.constantFrom(...FILE_NAMES), contentArb, (name, content) => {
        for (const d of detectors) {
          const [signals, ms] = timed(() => d.detect(`/project/${name}`, content));
          expect(Array.isArray(signals)).toBe(true);
          for (const s of signals) {
            expect(typeof s.type).toBe('string');
            expect(typeof s.severity).toBe('string');
          }
          expect(ms).toBeLessThan(BUDGET_MS);
        }
      }),
      { numRuns: 150 },
    );
  });

  it('stay within the time budget on large repeated-fragment input (ReDoS guard)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...FRAGMENTS), { minLength: 1, maxLength: 4 }),
        pattern => {
          const unit = pattern.join('');
          const content = unit.repeat(Math.ceil(20_000 / unit.length));
          const slow: string[] = [];
          for (const name of FILE_NAMES) {
            for (const d of detectors) {
              const [, ms] = timed(() => d.detect(`/project/${name}`, content));
              if (ms > BUDGET_MS) slow.push(`${name} / ${d.language}: ${ms.toFixed(0)}ms`);
            }
          }
          expect(slow).toEqual([]);
        },
      ),
      { numRuns: 15 },
    );
  });

  it('shared base detectors never throw on arbitrary strings', () => {
    fc.assert(
      fc.property(contentArb, contentArb, (a, b) => {
        detectGitUrlDependency('f', 'x', a);
        detectUrlDependency('f', 'x', a);
        detectWildcardVersion('f', 'x', a, b);
        const [, ms1] = timed(() => detectObfuscationInScript('f', 'x', a + b));
        const [, ms2] = timed(() => detectHardcodedSecrets('f', 'x', a + b));
        expect(ms1 + ms2).toBeLessThan(BUDGET_MS);
      }),
      { numRuns: 300 },
    );
  });

  it('shell-pipe helpers never throw and are consistent', () => {
    fc.assert(
      fc.property(contentArb, s => {
        expect(typeof isPipedRemoteExec(s)).toBe('boolean');
        const lines = splitLines(s);
        expect(lines.join('\n')).toBe(s.replace(/\r\n/g, '\n'));
        for (const l of lines) {
          const n = indentOf(l);
          expect(l.slice(0, n)).toMatch(/^[ \t]*$/);
          expect(l[n] === ' ' || l[n] === '\t').toBe(false);
        }
      }),
      { numRuns: 300 },
    );
  });
});

// ── isPipedRemoteExec against a reference oracle ───────────────────

const SHELLS = ['sh', 'bash', 'zsh', 'dash', 'ksh'];
const NON_SHELLS = ['sha256sum', 'shellcheck', 'tee out.sh', 'cat', 'python3', 'bashful', 'shx', 'node'];

/** Separators that are guaranteed to be whitespace (the matcher requires `\s` after the fetcher). */
const wsArb = fc.string({ unit: fc.constantFrom(' ', '\t'), minLength: 1, maxLength: 3 });
const optWsArb = fc.string({ unit: fc.constantFrom(' ', '\t'), maxLength: 2 });

/** Words that contain neither a fetcher name, a pipe, nor a shell word. */
const wordArb = fc.constantFrom('echo', 'set -e;', 'cd /tmp &&', 'RUN', 'apt-get update &&', 'x=1', '$(', '(', 'env');
const urlArb = fc.constantFrom('https://example.com/install', '-fsSL https://e.x/i', '-qO- http://h/s', '"$URL"', '-L -o- https://a.b/c.sh');
const tailArb = fc.constantFrom('', ' -s', ' -s -- --yes', ' -', '; echo done', ' && echo ok', ')', ' 2>&1');

const pipedLineArb = fc.record({
  prefix: fc.array(wordArb, { maxLength: 3 }),
  fetcher: fc.constantFrom('curl', 'wget'),
  /** Glue the fetcher to a word character so it is not a command word (`mycurl`, `curl-x`). */
  glued: fc.constantFrom('none', 'before', 'after'),
  url: urlArb,
  pipe: fc.boolean(),
  sudo: fc.option(fc.constantFrom('sudo', 'sudo -E', 'sudo -E -H', 'sudo -u root'), { nil: undefined }),
  target: fc.oneof(
    fc.constantFrom(...SHELLS).map(s => ({ s, shell: true })),
    fc.constantFrom(...NON_SHELLS).map(s => ({ s, shell: false })),
  ),
  tail: tailArb,
  ws: fc.array(fc.tuple(wsArb, optWsArb, optWsArb), { minLength: 1, maxLength: 1 }),
  pipeFirst: fc.boolean(),
});

type PipedLine = typeof pipedLineArb extends fc.Arbitrary<infer T> ? T : never;

function buildLine(l: PipedLine): string {
  const [[ws, ws1, ws2]] = l.ws;
  const fetcher = l.glued === 'before' ? `my${l.fetcher}` : l.glued === 'after' ? `${l.fetcher}-config` : l.fetcher;
  const fetch = `${fetcher}${ws}${l.url}`;
  // `sudo -u root` consumes `root` as a non-flag word, which the matcher does not skip.
  const pipe = l.pipe ? `${ws1}|${ws2}${l.sudo ? `${l.sudo} ` : ''}${l.target.s}${l.tail}` : l.tail;
  const prefix = l.prefix.length ? `${l.prefix.join(' ')} ` : '';
  return l.pipeFirst && l.pipe
    ? `${prefix}echo hi${pipe}; ${fetch}`
    : `${prefix}${fetch}${pipe}`;
}

/** Reference oracle, written from the spec rather than the implementation's regexes. */
function oracle(l: PipedLine): boolean {
  return l.glued === 'none'          // fetcher is a real command word
    && l.pipe                        // its output is piped somewhere
    && !l.pipeFirst                  // ...after the download, not before it
    && l.target.shell                // into a shell interpreter
    && l.sudo !== 'sudo -u root';    // through `sudo [-flags]` only
}

describe('isPipedRemoteExec agrees with a reference oracle', () => {
  it('on generated download-and-pipe command lines', () => {
    fc.assert(
      fc.property(pipedLineArb, l => {
        expect(isPipedRemoteExec(buildLine(l))).toBe(oracle(l));
      }),
      { numRuns: 1000 },
    );
  });
});
