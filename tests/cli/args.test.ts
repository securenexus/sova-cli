import { describe, it, expect } from 'vitest';
import {
  CliUsageError,
  formatCommandHelp,
  formatProgramHelp,
  parseCommandArgs,
  parseProgram,
  type CommandSpec,
  type ProgramSpec,
} from '../../src/cli/args.js';

const scan: CommandSpec = {
  name: 'scan',
  description: 'Scan a project',
  args: [{ name: 'path', description: 'Project root', optional: true }],
  options: [
    { flags: '-p, --path <dir>', description: 'Project root directory' },
    { flags: '-o, --output <file>', description: 'Output file', default: 'out.json' },
    { flags: '--include-dev', description: 'Include dev', default: true },
    { flags: '--no-include-dev', description: 'Exclude dev' },
    { flags: '-v, --verbose', description: 'Verbose', default: false },
    { flags: '-q, --quiet', description: 'Quiet', default: false },
    { flags: '--level <level>', description: 'Level', default: 'low', choices: ['high', 'low'] },
    { flags: '--no-sign', description: 'Skip signing' },
  ],
};

const sign: CommandSpec = {
  name: 'sign',
  description: 'Sign a manifest',
  args: [{ name: 'manifest', description: 'Manifest path' }],
  options: [{ flags: '--key-path <dir>', description: 'Key directory' }],
};

const program: ProgramSpec = {
  name: 'sova',
  description: 'SOVA test program',
  version: '9.9.9',
  commands: [scan, sign],
};

const parse = (argv: string[]) => parseCommandArgs(scan, argv);
const usageError = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CliUsageError);
    return (e as Error).message;
  }
  throw new Error('expected a CliUsageError');
};

describe('parseCommandArgs', () => {
  it('applies defaults, including true for a lone --no-x', () => {
    expect(parse([]).opts).toEqual({
      output: 'out.json', includeDev: true, verbose: false, quiet: false, level: 'low', sign: true,
    });
  });

  it('parses long options with separate and inline values', () => {
    expect(parse(['--path', 'a']).opts.path).toBe('a');
    expect(parse(['--path=a=b']).opts.path).toBe('a=b');
    expect(parse(['--path=']).opts.path).toBe('');
  });

  it('takes the next token as the value even if it looks like an option', () => {
    expect(parse(['--path', '--weird']).opts.path).toBe('--weird');
  });

  it('parses short options, attached values and grouped booleans', () => {
    expect(parse(['-p', 'a']).opts.path).toBe('a');
    expect(parse(['-pa']).opts.path).toBe('a');
    const { opts } = parse(['-vq']);
    expect(opts.verbose).toBe(true);
    expect(opts.quiet).toBe(true);
    expect(parse(['-vpa']).opts).toMatchObject({ verbose: true, path: 'a' });
    expect(parse(['-vp', 'a']).opts).toMatchObject({ verbose: true, path: 'a' });
  });

  it('handles negation and last-wins ordering', () => {
    expect(parse(['--no-include-dev']).opts.includeDev).toBe(false);
    expect(parse(['--no-include-dev', '--include-dev']).opts.includeDev).toBe(true);
    expect(parse(['--no-sign']).opts.sign).toBe(false);
    expect(parse(['-o', 'x', '-o', 'y']).opts.output).toBe('y');
  });

  it('treats everything after -- as positional', () => {
    expect(parse(['--', '--path']).args).toEqual(['--path']);
    expect(parse(['-']).args).toEqual(['-']);
  });

  it('accepts an optional positional and rejects extras', () => {
    expect(parse(['dir']).args).toEqual(['dir']);
    expect(usageError(() => parse(['a', 'b']))).toBe(
      "too many arguments for 'scan'. Expected at most 1 argument but got 2.",
    );
  });

  it('requires required positionals', () => {
    expect(usageError(() => parseCommandArgs(sign, []))).toBe("missing required argument 'manifest'");
    expect(parseCommandArgs(sign, ['m.json']).args).toEqual(['m.json']);
    expect(usageError(() => parseCommandArgs(sign, ['a', 'b']))).toBe(
      "too many arguments for 'sign'. Expected 1 argument but got 2.",
    );
  });

  it('appends the excess-arguments hint when given', () => {
    const cmd: CommandSpec = { ...sign, excessArgumentsHint: 'Hint here.' };
    expect(usageError(() => parseCommandArgs(cmd, ['a', 'b']))).toMatch(/\nHint here\.$/);
  });

  it('reports unknown options with commander wording', () => {
    expect(usageError(() => parse(['--nope']))).toBe("unknown option '--nope'");
    expect(usageError(() => parse(['--nope=1']))).toBe("unknown option '--nope'");
    expect(usageError(() => parse(['-x']))).toBe("unknown option '-x'");
    expect(usageError(() => parse(['-vx']))).toBe("unknown option '-x'");
  });

  it('reports missing values', () => {
    expect(usageError(() => parse(['--path']))).toBe("option '-p, --path <dir>' argument missing");
    expect(usageError(() => parse(['-p']))).toBe("option '-p, --path <dir>' argument missing");
  });

  it('rejects a value on a boolean flag', () => {
    expect(usageError(() => parse(['--verbose=yes']))).toBe("option '-v, --verbose' does not take an argument");
  });

  it('enforces choices', () => {
    expect(parse(['--level', 'high']).opts.level).toBe('high');
    expect(usageError(() => parse(['--level', 'mid']))).toBe(
      "option '--level <level>' argument 'mid' is invalid. Allowed choices are high, low.",
    );
  });

  it('never resolves prototype keys as options', () => {
    for (const name of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      expect(() => parse([`--${name}`])).toThrow(CliUsageError);
    }
    expect(Object.getPrototypeOf(parse([]).opts)).toBe(Object.prototype);
  });

  it('rejects malformed specs at definition time', () => {
    const bad = (flags: string) => () => parseCommandArgs({ ...sign, options: [{ flags, description: '' }] }, []);
    expect(bad('--Path')).toThrow(/Invalid option flags/);
    expect(bad('-pp, --path')).toThrow(/Invalid option flags/);
    expect(() => parseCommandArgs({
      ...sign,
      options: [{ flags: '-a, --aa', description: '' }, { flags: '-a, --bb', description: '' }],
    }, [])).toThrow(/Duplicate option -a/);
    expect(() => parseCommandArgs({
      ...sign,
      options: [{ flags: '--aa', description: '' }, { flags: '--aa', description: '' }],
    }, [])).toThrow(/Duplicate option --aa/);
  });
});

describe('parseProgram', () => {
  it('prints program help for no args, -h, --help and help', () => {
    for (const argv of [[], ['-h'], ['--help'], ['help']]) {
      const r = parseProgram(program, argv);
      expect(r).toEqual({ kind: 'output', text: formatProgramHelp(program), exitCode: 0 });
    }
  });

  it('prints the version', () => {
    expect(parseProgram(program, ['-V'])).toEqual({ kind: 'output', text: '9.9.9\n', exitCode: 0 });
    expect(parseProgram(program, ['--version'])).toMatchObject({ text: '9.9.9\n' });
  });

  it('prints command help via help <cmd> and <cmd> --help, even with bad options', () => {
    const text = formatCommandHelp(program, scan);
    expect(parseProgram(program, ['help', 'scan'])).toMatchObject({ kind: 'output', text });
    expect(parseProgram(program, ['scan', '--help'])).toMatchObject({ kind: 'output', text });
    expect(parseProgram(program, ['scan', '--nope', '-h'])).toMatchObject({ kind: 'output', text });
  });

  it('does not treat --help after -- as a help request', () => {
    const r = parseProgram(program, ['sign', '--', '--help']);
    expect(r).toMatchObject({ kind: 'command', parsed: { args: ['--help'] } });
  });

  it('dispatches to the named command', () => {
    const r = parseProgram(program, ['sign', 'm.json', '--key-path', 'k']);
    expect(r.kind).toBe('command');
    if (r.kind === 'command') {
      expect(r.parsed.command.name).toBe('sign');
      expect(r.parsed.args).toEqual(['m.json']);
      expect(r.parsed.opts.keyPath).toBe('k');
    }
  });

  it('reports unknown commands and top-level options', () => {
    expect(usageError(() => parseProgram(program, ['nope']))).toBe("unknown command 'nope'");
    expect(usageError(() => parseProgram(program, ['help', 'nope']))).toBe("unknown command 'nope'");
    expect(usageError(() => parseProgram(program, ['--nope=1']))).toBe("unknown option '--nope'");
    expect(usageError(() => parseProgram(program, ['constructor']))).toBe("unknown command 'constructor'");
  });
});

describe('help text', () => {
  it('matches the commander layout for the program', () => {
    expect(formatProgramHelp(program)).toBe([
      'Usage: sova [options] [command]',
      '',
      'SOVA test program',
      '',
      'Options:',
      '  -V, --version              Show SOVA version',
      '  -h, --help                 display help for command',
      '',
      'Commands:',
      '  scan [options] [path]      Scan a project',
      '  sign [options] <manifest>  Sign a manifest',
      '  help [command]             display help for command',
      '',
    ].join('\n'));
  });

  it('shows arguments, defaults and choices, wrapped at 80 columns', () => {
    const text = formatCommandHelp(program, scan);
    expect(text).toContain('Usage: sova scan [options] [path]');
    expect(text).toContain('Arguments:\n  path  Project root');
    expect(text).toMatch(/-o, --output <file> +Output file \(default: "out.json"\)/);
    expect(text).toContain('(choices: high, low)');
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(80);
  });

  it('wraps long descriptions onto aligned continuation lines', () => {
    const cmd: CommandSpec = {
      name: 'x', description: 'd',
      options: [{ flags: '--long-flag', description: 'word '.repeat(40).trim() }],
    };
    const lines = formatCommandHelp(program, cmd).split('\n').filter(l => l.includes('word'));
    expect(lines.length).toBeGreaterThan(1);
    const col = lines[0].indexOf('word');
    for (const l of lines.slice(1)) expect(l.indexOf('word')).toBe(col);
  });
});

describe('robustness', () => {
  // Deterministic PRNG so failures reproduce.
  let seed = 0x5eed;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  const tokens = [
    '--path', '-p', '--path=', '--path=x', '-pa', '-vq', '-vqp', '--no-include-dev', '--include-dev',
    '--level', 'high', 'mid', '--', '-', '--nope', '-x', '--verbose=1', 'scan', 'sign', 'help', '-h',
    '--help', '-V', '__proto__', '--__proto__', '--constructor', '=', '--=', '---', '-=', 'a b', '',
  ];

  it('random argv only ever yields a result or a CliUsageError', () => {
    for (let n = 0; n < 5000; n++) {
      const argv = Array.from({ length: Math.floor(rand() * 8) }, () => pick(tokens));
      try {
        parseProgram(program, argv);
      } catch (e) {
        if (!(e instanceof CliUsageError)) throw new Error(`argv ${JSON.stringify(argv)} threw ${e}`);
      }
    }
  });

  it('is linear in argv size', () => {
    const big = Array.from({ length: 200_000 }, (_, i) => (i % 2 ? '-vq' : '--no-include-dev'));
    const t = performance.now();
    parseCommandArgs(scan, big);
    expect(performance.now() - t).toBeLessThan(500);

    const longValue = 'x'.repeat(5_000_000);
    const t2 = performance.now();
    expect(parseCommandArgs(scan, [`--path=${longValue}`]).opts.path).toHaveLength(5_000_000);
    expect(performance.now() - t2).toBeLessThan(500);
  });
});
