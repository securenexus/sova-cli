/**
 * Property-based fuzzing for the dependency-free CLI parser (src/cli/args.ts).
 *
 * argv is user input: any token sequence must either parse or be rejected with
 * CliUsageError (printed as a usage message, exit 1) — never crash with another
 * error type. Generated valid option combinations must parse back to the values
 * that produced them.
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  CliUsageError,
  parseCommandArgs,
  parseProgram,
  type CommandSpec,
  type OptionValues,
  type ProgramSpec,
} from '../../src/cli/args.js';

const LEVELS = ['critical', 'high', 'medium', 'low', 'info'] as const;

/** Mirrors the shape of the real `scan` command: value options, choices, paired and lone negations. */
const scan: CommandSpec = {
  name: 'scan',
  description: 'Scan a project',
  args: [{ name: 'path', description: 'Project root', optional: true }],
  options: [
    { flags: '-p, --path <dir>', description: 'Project root directory' },
    { flags: '--project <slug>', description: 'Project slug' },
    { flags: '-o, --output <file>', description: 'Output file', default: 'out.json' },
    { flags: '-l, --languages <langs>', description: 'Language filter' },
    { flags: '--include-dev', description: 'Include dev', default: true },
    { flags: '--no-include-dev', description: 'Exclude dev' },
    { flags: '-v, --verbose', description: 'Verbose', default: false },
    { flags: '-q, --quiet', description: 'Quiet', default: false },
    { flags: '--max-depth <n>', description: 'Max depth', default: '10' },
    { flags: '--signal-level <level>', description: 'Level', default: 'low', choices: LEVELS },
    { flags: '--no-sign', description: 'Skip signing' },
  ],
};

const sign: CommandSpec = {
  name: 'sign',
  description: 'Sign a manifest',
  args: [{ name: 'manifest', description: 'Manifest path' }],
  options: [{ flags: '--key-path <dir>', description: 'Key directory' }],
};

const verify: CommandSpec = {
  name: 'verify',
  description: 'Verify a manifest',
  args: [{ name: 'manifest', description: 'Manifest path' }],
  options: [],
};

const program: ProgramSpec = {
  name: 'sova',
  description: 'Test program',
  version: '0.0.0-test',
  commands: [scan, sign, verify],
};

/** Run `fn`; a CliUsageError is an acceptable outcome, anything else fails the property. */
function returnsOrUsageError(fn: () => unknown): void {
  try {
    fn();
  } catch (e) {
    if (!(e instanceof CliUsageError)) throw e;
    expect(e.exitCode).toBe(1);
  }
}

// Tokens that exercise every branch: real/unknown/negated options, inline `=`,
// grouped shorts, terminators, help/version, prototype-ish names, odd unicode.
const TOKENS = [
  'scan', 'sign', 'verify', 'help', 'unknown', '-', '--', '---', '-h', '--help', '-V', '--version',
  '-p', '--path', '--path=', '--path=a=b', '-pdir', '-vq', '-vqp', '-qv', '-x', '-vx', '--verbose',
  '--verbose=1', '--no-sign', '--sign', '--no-include-dev', '--include-dev', '--signal-level',
  '--signal-level=high', '--signal-level=nope', '--max-depth', '--key-path', '--project', '-o', '-l',
  '--__proto__', '--constructor', '-_', '=', '', ' ', '-é', '-😀', '--\u0000',
  '.', 'a', 'path/to/dir',
];
const tokenArb = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom(...TOKENS) },
  { weight: 1, arbitrary: fc.string({ unit: 'binary', maxLength: 6 }) },
);
const argvArb = fc.array(tokenArb, { maxLength: 8 });

describe('CLI argument parser fuzzing', () => {
  it('parseProgram returns a result or throws CliUsageError for any argv', () => {
    fc.assert(
      fc.property(argvArb, argv => {
        returnsOrUsageError(() => {
          const r = parseProgram(program, argv);
          if (r.kind === 'output') expect(typeof r.text).toBe('string');
          else expect(Array.isArray(r.parsed.args)).toBe(true);
        });
      }),
      { numRuns: 1000 },
    );
  });

  it('parseCommandArgs returns a result or throws CliUsageError for any argv, on every command', () => {
    fc.assert(
      fc.property(fc.constantFrom(scan, sign, verify), argvArb, (cmd, argv) => {
        returnsOrUsageError(() => parseCommandArgs(cmd, argv));
      }),
      { numRuns: 1000 },
    );
  });

  it('never writes option keys onto Object.prototype', () => {
    fc.assert(
      fc.property(argvArb, argv => {
        returnsOrUsageError(() => parseCommandArgs(scan, argv));
        expect(({} as Record<string, unknown>).path).toBeUndefined();
        expect(({} as Record<string, unknown>).verbose).toBeUndefined();
      }),
      { numRuns: 200 },
    );
  });

  // ── Round trip: generated valid invocations parse back to their values ──

  /** Any string at all is a legal option value when passed as a separate or `=` token. */
  const valueArb = fc.string({ unit: 'binary', maxLength: 10 });
  const maybe = <T>(arb: fc.Arbitrary<T>) => fc.option(arb, { nil: undefined });

  const choiceArb = fc.record({
    path: maybe(valueArb),
    project: maybe(valueArb),
    output: maybe(valueArb),
    languages: maybe(valueArb),
    maxDepth: maybe(valueArb),
    signalLevel: maybe(fc.constantFrom(...LEVELS)),
    includeDev: maybe(fc.boolean()),
    verbose: maybe(fc.constant(true)),
    quiet: maybe(fc.constant(true)),
    sign: maybe(fc.constant(false)),
    positional: maybe(valueArb),
  });

  type Choices = typeof choiceArb extends fc.Arbitrary<infer T> ? T : never;

  const LONG: Record<string, string> = {
    path: 'path', project: 'project', output: 'output', languages: 'languages',
    maxDepth: 'max-depth', signalLevel: 'signal-level',
  };
  const SHORT: Record<string, string | undefined> = { path: 'p', output: 'o', languages: 'l' };

  /** Encode one value option as argv tokens in one of the accepted spellings. */
  function encodeValue(key: string, value: string, style: number): string[] {
    const short = SHORT[key];
    switch (style % 4) {
      case 0: return [`--${LONG[key]}`, value];
      case 1: return [`--${LONG[key]}=${value}`];
      case 2: return short ? [`-${short}`, value] : [`--${LONG[key]}`, value];
      default: return short && value !== '' ? [`-${short}${value}`] : [`--${LONG[key]}=${value}`];
    }
  }

  function encode(c: Choices, styles: number[], order: number[], groupShorts: boolean): string[] {
    const groups: string[][] = [];
    let s = 0;
    for (const key of Object.keys(LONG)) {
      const v = c[key as keyof Choices];
      if (typeof v === 'string') groups.push(encodeValue(key, v, styles[s++ % styles.length]));
    }
    if (c.includeDev !== undefined) groups.push([c.includeDev ? '--include-dev' : '--no-include-dev']);
    if (c.sign === false) groups.push(['--no-sign']);
    if (groupShorts && c.verbose && c.quiet) {
      groups.push(['-vq']);
    } else {
      if (c.verbose) groups.push([styles[0] % 2 ? '-v' : '--verbose']);
      if (c.quiet) groups.push([styles[0] % 2 ? '-q' : '--quiet']);
    }
    // Deterministic shuffle driven by the generated `order`.
    const shuffled = groups
      .map((g, i) => ({ g, k: order[i % order.length] * 1000 + i }))
      .sort((a, b) => a.k - b.k)
      .flatMap(x => x.g);
    // `--` lets the positional be anything, even something that looks like an option.
    if (c.positional !== undefined) shuffled.push('--', c.positional);
    return shuffled;
  }

  function expectedOpts(c: Choices): OptionValues {
    return {
      output: c.output ?? 'out.json',
      includeDev: c.includeDev ?? true,
      verbose: c.verbose ?? false,
      quiet: c.quiet ?? false,
      maxDepth: c.maxDepth ?? '10',
      signalLevel: c.signalLevel ?? 'low',
      sign: c.sign ?? true,
      ...(c.path !== undefined && { path: c.path }),
      ...(c.project !== undefined && { project: c.project }),
      ...(c.languages !== undefined && { languages: c.languages }),
    };
  }

  const roundTripArb = fc.record({
    choices: choiceArb,
    styles: fc.array(fc.nat({ max: 3 }), { minLength: 1, maxLength: 8 }),
    order: fc.array(fc.nat({ max: 20 }), { minLength: 1, maxLength: 12 }),
    groupShorts: fc.boolean(),
  });

  it('parseCommandArgs: generated valid invocations parse back to their values', () => {
    fc.assert(
      fc.property(roundTripArb, ({ choices, styles, order, groupShorts }) => {
        const argv = encode(choices, styles, order, groupShorts);
        const parsed = parseCommandArgs(scan, argv);
        expect(parsed.opts).toEqual(expectedOpts(choices));
        expect(parsed.args).toEqual(choices.positional === undefined ? [] : [choices.positional]);
      }),
      { numRuns: 500 },
    );
  });

  it('parseProgram: generated valid invocations parse back to their values', () => {
    // parseProgram treats a bare -h/--help anywhere before `--` as a help request
    // (even in a value slot), so values that are exactly a help flag are excluded.
    const notHelp = (v: string | undefined) => v !== '-h' && v !== '--help';
    fc.assert(
      fc.property(
        roundTripArb.filter(({ choices: c }) =>
          [c.path, c.project, c.output, c.languages, c.maxDepth].every(notHelp)),
        ({ choices, styles, order, groupShorts }) => {
          const r = parseProgram(program, ['scan', ...encode(choices, styles, order, groupShorts)]);
          expect(r.kind).toBe('command');
          if (r.kind !== 'command') return;
          expect(r.parsed.command.name).toBe('scan');
          expect(r.parsed.opts).toEqual(expectedOpts(choices));
        },
      ),
      { numRuns: 300 },
    );
  });

  it('rejects any value outside the declared choices with CliUsageError', () => {
    fc.assert(
      fc.property(valueArb.filter(v => !(LEVELS as readonly string[]).includes(v)), v => {
        expect(() => parseCommandArgs(scan, ['--signal-level', v])).toThrow(CliUsageError);
        expect(() => parseCommandArgs(scan, [`--signal-level=${v}`])).toThrow(CliUsageError);
      }),
      { numRuns: 200 },
    );
  });
});
