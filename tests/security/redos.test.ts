/**
 * ReDoS regression sweep.
 *
 * Signal detectors run regexes over untrusted repository files. Every detector is
 * fed large adversarial inputs that trigger polynomial/exponential backtracking in
 * the usual bad shapes (`\s+` spanning newlines, `.*X.*`, `(a+)*`, lazy `[\s\S]*?`
 * between unclosed tags). A linear detector finishes each in a few ms; the budget
 * is generous so the test is about complexity class, not machine speed.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { ISignalDetector } from '../../src/security/types.js';

const SIGNALS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../src/security/signals');
const N = 50_000;
const BUDGET_MS = 250;

const rep = (s: string) => s.repeat(Math.ceil(N / s.length));

const INPUTS: Record<string, string> = {
  spaces: rep(' '),
  newlines: rep('\n'),
  blankIndented: rep(' \n'),
  tabsNewlines: rep('\t\n'),
  crlf: rep('\r\n'),
  indentedLines: rep('    a\n'),
  words: rep('ab '),
  letters: rep('a'),
  stars: rep('*') + 'b*',
  dots: rep('.'),
  runKey: 'run:' + rep(' '),
  runCurls: 'run:' + rep(' curl'),
  runBlock: 'run: |\n' + rep('  x\n'),
  runBlockCurl: 'run: |\n' + rep('  curl x\n'),
  dockerRun: 'RUN' + rep(' '),
  dockerRunCurl: 'RUN ' + rep('curl '),
  continuations: 'RUN a' + rep(' \\\n'),
  repoOpen: rep('<repository>'),
  repoUrl: rep('<repository><url>'),
  pipes: rep('| '),
  makefile: rep('WriteMakefile('),
  erlDeps: rep('{deps,['),
  braces: rep('{'),
  parens: rep('('),
  quotes: rep('"'),
  squotes: rep("'"),
  backslashes: rep('\\'),
  eqSpaces: rep('= '),
  colonSpaces: rep(': '),
  dashSpaces: rep('- '),
  commaSpaces: rep(', '),
  angles: rep('<'),
  hashes: rep('#'),
  ats: rep('@'),
  slashes: rep('/'),
  interpolation: rep('${'),
  assignQuote: rep('a = "'),
};

/** One file name per ecosystem so each detector's routing reaches its regexes. */
const FILE_NAMES = [
  'Dockerfile', 'app.dockerfile', 'docker-compose.yml', 'compose.yaml', '.github/workflows/ci.yml',
  'pom.xml', 'build.gradle', 'build.gradle.kts', 'Makefile.PL', 'rebar.config', 'Project.toml',
  'DESCRIPTION', 'package.json', 'setup.py', 'pyproject.toml', 'Gemfile', 'x.gemspec', 'Cargo.toml',
  'build.rs', 'go.mod', 'x.csproj', 'composer.json', 'main.tf', 'Podfile', 'Package.swift',
  'pubspec.yaml', 'mix.exs', 'x.cabal', 'build.sbt', 'x.opam', 'CMakeLists.txt', 'conanfile.py',
  'haxelib.json', 'App.java', 'App.kt', 'app.js', 'app.ts', 'app.py', 'app.rb', 'main.go', 'x.php',
  'x.c', 'x.ex', 'x.hs', 'x.scala', 'x.pl', 'x.ml', 'x.jl', 'x.R', 'x.swift', 'x.dart', 'x.erl',
  'x.cs', 'x.rs', 'x.hx',
];

async function loadDetectors(): Promise<Array<[string, ISignalDetector]>> {
  const files = readdirSync(SIGNALS_DIR).filter(f => f.endsWith('-signals.ts'));
  const out: Array<[string, ISignalDetector]> = [];
  for (const f of files) {
    const mod = await import(join(SIGNALS_DIR, f)) as Record<string, unknown>;
    for (const v of Object.values(mod)) {
      if (typeof v === 'function' && typeof (v as { prototype?: { detect?: unknown } }).prototype?.detect === 'function') {
        out.push([f, new (v as new () => ISignalDetector)()]);
      }
    }
  }
  return out;
}

describe('signal detectors are linear-time on adversarial input', async () => {
  const detectors = await loadDetectors();

  it('found the detectors', () => {
    expect(detectors.length).toBeGreaterThanOrEqual(20);
  });

  for (const [file, detector] of detectors) {
    it(file, () => {
      const slow: string[] = [];
      for (const [inputName, input] of Object.entries(INPUTS)) {
        for (const name of FILE_NAMES) {
          const t = performance.now();
          detector.detect(`/project/${name}`, input);
          const ms = performance.now() - t;
          if (ms > BUDGET_MS) slow.push(`${name} × ${inputName}: ${ms.toFixed(0)}ms`);
        }
      }
      expect(slow).toEqual([]);
    });
  }

  it('docker routing is linear on very long file names', async () => {
    const { DockerSignals } = await import('../../src/security/signals/docker-signals.js');
    const t = performance.now();
    new DockerSignals().detect('/p/docker-compose' + '.'.repeat(N * 4), '');
    expect(performance.now() - t).toBeLessThan(BUDGET_MS);
  });
}, 120_000);
