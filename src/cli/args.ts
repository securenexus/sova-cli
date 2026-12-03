/**
 * Minimal, dependency-free command-line parser for the SOVA CLI.
 *
 * Replaces `commander` (v13+ is ESM-only and cannot be loaded from this
 * CommonJS package). Deliberately small: declarative command specs, GNU-style
 * options, and commander-compatible help text, error messages and exit codes.
 *
 * Supported syntax:
 *   --long            boolean flag
 *   --no-long         negated boolean (default true unless a positive form exists)
 *   --long value      option with a value (also --long=value)
 *   -s value / -svalue / -abc   short options; booleans may be grouped
 *   --                end of options; the rest are positional
 *
 * Every function here is linear in the size of argv and never uses regexes on
 * untrusted input beyond fixed, anchored patterns on the (static) spec.
 */

export interface OptionSpec {
  /** commander-style flags: `-p, --path <dir>`, `--include-dev`, `--no-sign`. */
  flags: string;
  description: string;
  default?: string | boolean;
  /** Allowed values for an option that takes a value. */
  choices?: readonly string[];
}

export interface ArgumentSpec {
  name: string;
  description: string;
  /** Optional arguments must come after all required ones. */
  optional?: boolean;
}

export interface CommandSpec {
  name: string;
  description: string;
  /** Required positional arguments, in order. */
  args?: readonly ArgumentSpec[];
  options: readonly OptionSpec[];
  /** Extra line appended to the "too many arguments" error. */
  excessArgumentsHint?: string;
}

export interface ProgramSpec {
  name: string;
  description: string;
  version: string;
  commands: readonly CommandSpec[];
}

export type OptionValues = Record<string, string | boolean | undefined>;

export interface ParsedCommand {
  command: CommandSpec;
  args: string[];
  opts: OptionValues;
}

/** Outcome of parsing argv: run a command, or print text and exit. */
export type ParseResult =
  | { kind: 'command'; parsed: ParsedCommand }
  | { kind: 'output'; text: string; exitCode: 0 };

/** A usage error: the message is printed as `error: <message>` and the process exits 1. */
export class CliUsageError extends Error {
  readonly exitCode = 1;
  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}

// ── Option model ───────────────────────────────────────────────────

interface OptionModel {
  spec: OptionSpec;
  short?: string;
  long: string;
  /** Name of the value placeholder, e.g. `dir`; undefined for booleans. */
  valueName?: string;
  negated: boolean;
  /** camelCase key in the result, without any `no-` prefix. */
  key: string;
}

const FLAGS_RE = /^(?:-([A-Za-z]), )?--([a-z][a-z0-9-]*)(?: <([a-z][a-z0-9-]*)>)?$/;

function camelCase(name: string): string {
  return name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

function modelOption(spec: OptionSpec): OptionModel {
  const m = FLAGS_RE.exec(spec.flags);
  if (!m) throw new Error(`Invalid option flags: ${spec.flags}`);
  const [, short, long, valueName] = m;
  const negated = long.startsWith('no-') && !valueName;
  return { spec, short, long, valueName, negated, key: camelCase(negated ? long.slice(3) : long) };
}

function buildIndex(command: CommandSpec) {
  const models = command.options.map(modelOption);
  const byLong = new Map<string, OptionModel>();
  const byShort = new Map<string, OptionModel>();
  for (const o of models) {
    if (byLong.has(o.long)) throw new Error(`Duplicate option --${o.long} in ${command.name}`);
    byLong.set(o.long, o);
    if (o.short) {
      if (byShort.has(o.short)) throw new Error(`Duplicate option -${o.short} in ${command.name}`);
      byShort.set(o.short, o);
    }
  }
  return { models, byLong, byShort };
}

function defaults(models: OptionModel[]): OptionValues {
  const opts: OptionValues = {};
  for (const o of models) {
    if (o.spec.default !== undefined) {
      opts[o.key] = o.spec.default;
    } else if (o.negated && !models.some(p => !p.negated && p.key === o.key)) {
      // A lone `--no-x` means x defaults to true (commander semantics).
      opts[o.key] = true;
    }
  }
  return opts;
}

function assign(opts: OptionValues, o: OptionModel, value: string | true): void {
  if (o.valueName) {
    const v = value as string;
    if (o.spec.choices && !o.spec.choices.includes(v)) {
      throw new CliUsageError(
        `option '${o.spec.flags}' argument '${v}' is invalid. Allowed choices are ${o.spec.choices.join(', ')}.`,
      );
    }
    opts[o.key] = v;
  } else {
    opts[o.key] = !o.negated;
  }
}

// ── Parsing ────────────────────────────────────────────────────────

const HELP_FLAGS = new Set(['-h', '--help']);

/** True when argv asks for help before any `--` terminator. */
function wantsHelp(argv: readonly string[]): boolean {
  for (const a of argv) {
    if (a === '--') return false;
    if (HELP_FLAGS.has(a)) return true;
  }
  return false;
}

/** Parse the arguments that follow a command name. */
export function parseCommandArgs(command: CommandSpec, argv: readonly string[]): ParsedCommand {
  const { models, byLong, byShort } = buildIndex(command);
  const opts = defaults(models);
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }

    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = arg.slice(2, eq === -1 ? undefined : eq);
      const o = byLong.get(name);
      if (!o) throw new CliUsageError(`unknown option '--${name}'`);
      if (o.valueName) {
        let value: string | undefined;
        if (eq !== -1) value = arg.slice(eq + 1);
        else if (i + 1 < argv.length) value = argv[++i];
        if (value === undefined) throw new CliUsageError(`option '${o.spec.flags}' argument missing`);
        assign(opts, o, value);
      } else {
        if (eq !== -1) throw new CliUsageError(`option '${o.spec.flags}' does not take an argument`);
        assign(opts, o, true);
      }
      continue;
    }

    if (arg.length > 1 && arg.startsWith('-')) {
      // One or more short options: -v, -vq, -p dir, -pdir
      for (let j = 1; j < arg.length; j++) {
        const o = byShort.get(arg[j]);
        if (!o) throw new CliUsageError(`unknown option '-${arg[j]}'`);
        if (o.valueName) {
          let value: string | undefined = arg.slice(j + 1);
          if (value === '') value = i + 1 < argv.length ? argv[++i] : undefined;
          if (value === undefined) throw new CliUsageError(`option '${o.spec.flags}' argument missing`);
          assign(opts, o, value);
          break;
        }
        assign(opts, o, true);
      }
      continue;
    }

    positional.push(arg);
  }

  const expected = command.args ?? [];
  const required = expected.filter(a => !a.optional).length;
  if (positional.length < required) {
    throw new CliUsageError(`missing required argument '${expected[positional.length].name}'`);
  }
  if (positional.length > expected.length) {
    const n = expected.length;
    let msg = `too many arguments for '${command.name}'. Expected ${required === n ? '' : 'at most '}${n} argument${n === 1 ? '' : 's'} but got ${positional.length}.`;
    if (command.excessArgumentsHint) msg += `\n${command.excessArgumentsHint}`;
    throw new CliUsageError(msg);
  }

  return { command, args: positional, opts };
}

/** Parse a full argv (without the node and script entries). */
export function parseProgram(program: ProgramSpec, argv: readonly string[]): ParseResult {
  const [first, ...rest] = argv;

  if (first === undefined || HELP_FLAGS.has(first)) {
    return { kind: 'output', text: formatProgramHelp(program), exitCode: 0 };
  }
  if (first === '-V' || first === '--version') {
    return { kind: 'output', text: `${program.version}\n`, exitCode: 0 };
  }
  if (first === 'help') {
    const target = rest[0];
    if (target === undefined) return { kind: 'output', text: formatProgramHelp(program), exitCode: 0 };
    const cmd = program.commands.find(c => c.name === target);
    if (!cmd) throw new CliUsageError(`unknown command '${target}'`);
    return { kind: 'output', text: formatCommandHelp(program, cmd), exitCode: 0 };
  }
  if (first.startsWith('-')) {
    throw new CliUsageError(`unknown option '${first.split('=')[0]}'`);
  }

  const command = program.commands.find(c => c.name === first);
  if (!command) throw new CliUsageError(`unknown command '${first}'`);

  if (wantsHelp(rest)) {
    return { kind: 'output', text: formatCommandHelp(program, command), exitCode: 0 };
  }
  return { kind: 'command', parsed: parseCommandArgs(command, rest) };
}

// ── Help ───────────────────────────────────────────────────────────

const HELP_WIDTH = 80;

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

function table(rows: Array<[string, string]>, minTermWidth = 0): string {
  const termWidth = Math.max(minTermWidth, ...rows.map(([t]) => t.length));
  const descWidth = Math.max(20, HELP_WIDTH - 2 - termWidth - 2);
  const out: string[] = [];
  for (const [term, desc] of rows) {
    const [head, ...tail] = wrap(desc, descWidth);
    out.push(`  ${term.padEnd(termWidth)}  ${head}`.trimEnd());
    for (const t of tail) out.push(`  ${' '.repeat(termWidth)}  ${t}`);
  }
  return out.join('\n');
}

function describeDefault(value: string | boolean): string {
  return typeof value === 'string' ? `"${value}"` : String(value);
}

function commandUsageTerm(cmd: CommandSpec): string {
  const parts = [cmd.name];
  if (cmd.options.length) parts.push('[options]');
  for (const a of cmd.args ?? []) parts.push(a.optional ? `[${a.name}]` : `<${a.name}>`);
  return parts.join(' ');
}

export function formatProgramHelp(program: ProgramSpec): string {
  const optionRows: Array<[string, string]> = [
    ['-V, --version', `Show ${program.name.toUpperCase()} version`],
    ['-h, --help', 'display help for command'],
  ];
  const commandRows: Array<[string, string]> = [
    ...program.commands.map(c => [commandUsageTerm(c), c.description] as [string, string]),
    ['help [command]', 'display help for command'],
  ];
  // Both sections share one column width, as commander lays them out.
  const width = Math.max(...[...optionRows, ...commandRows].map(([t]) => t.length));
  const options = table(optionRows, width);
  const commands = table(commandRows, width);
  return [
    `Usage: ${program.name} [options] [command]`,
    '',
    program.description,
    '',
    'Options:',
    options,
    '',
    'Commands:',
    commands,
    '',
  ].join('\n');
}

export function formatCommandHelp(program: ProgramSpec, cmd: CommandSpec): string {
  const rows: Array<[string, string]> = cmd.options.map(o => {
    let desc = o.description;
    if (o.default !== undefined) desc += ` (default: ${describeDefault(o.default)})`;
    if (o.choices) desc += ` (choices: ${o.choices.join(', ')})`;
    return [o.flags, desc];
  });
  rows.push(['-h, --help', 'display help for command']);

  const sections = [`Usage: ${program.name} ${commandUsageTerm(cmd)}`, '', cmd.description, ''];
  if (cmd.args?.length) {
    sections.push('Arguments:', table(cmd.args.map(a => [a.name, a.description])), '');
  }
  sections.push('Options:', table(rows), '');
  return sections.join('\n');
}
