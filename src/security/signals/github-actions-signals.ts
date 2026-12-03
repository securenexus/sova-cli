/**
 * GitHub Actions security signal detection (.yml workflow files).
 */

import type { SecuritySignal, ISignalDetector } from '../types.js';
import { createSignal } from '../types.js';
import { indentOf, isPipedRemoteExec, splitLines } from './shell-pipe.js';

/** `run:` key, optionally as a list item; captures the value after the colon. */
const RUN_KEY = /^[ \t]*(?:-[ \t]+)?run[ \t]*:(.*)$/;
/** YAML block scalar header: `|` or `>` with optional chomping/indent indicators. */
const BLOCK_HEADER = /^([|>])[+-]?\d?[+-]?[ \t]*(?:#.*)?$/;

/**
 * Yield, per `run:` step, the first shell command that pipes a download into a shell.
 * Literal blocks (`|`) are checked line by line, joining `\` continuations;
 * folded blocks (`>`) are joined into one command, as YAML folds them.
 */
function* pipedRunCommands(content: string): Generator<string> {
  const lines = splitLines(content);
  for (let i = 0; i < lines.length; i++) {
    const m = RUN_KEY.exec(lines[i]);
    if (!m) continue;
    const value = m[1].trim();
    const header = BLOCK_HEADER.exec(value);

    if (!header) {
      if (isPipedRemoteExec(value)) yield value;
      continue;
    }

    // Block body: following lines indented deeper than the `run:` line (blank lines allowed).
    const runIndent = indentOf(lines[i]);
    const body: string[] = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const line = lines[j];
      if (line.trim() === '') { body.push(''); continue; }
      if (indentOf(line) <= runIndent) break;
      body.push(line.trim());
    }
    i = j - 1;

    const commands = header[1] === '>'
      ? [body.filter(Boolean).join(' ')]
      : joinContinuations(body);
    const hit = commands.find(isPipedRemoteExec);
    if (hit !== undefined) yield hit;
  }
}

/** Merge lines ending in a shell `\` continuation. */
function joinContinuations(lines: string[]): string[] {
  const out: string[] = [];
  let buf = '';
  for (const line of lines) {
    if (line.endsWith('\\')) { buf += line.slice(0, -1) + ' '; continue; }
    out.push(buf + line);
    buf = '';
  }
  if (buf) out.push(buf);
  return out;
}

export class GithubActionsSignals implements ISignalDetector {
  language = 'github-actions';

  detect(filePath: string, content: string): SecuritySignal[] {
    if (!filePath.endsWith('.yml') && !filePath.endsWith('.yaml')) return [];

    const signals: SecuritySignal[] = [];

    // Critical: piped remote execution in run steps (curl/wget | bash/sh).
    // Line scanner instead of one big regex: the old multi-line pattern backtracked
    // exponentially on long `run: |` blocks (CodeQL js/redos).
    for (const command of pipedRunCommands(content)) {
      signals.push(createSignal(filePath, this.language, 'install-script', 'piped-remote-exec',
        'Workflow step pipes remote content to shell — arbitrary code execution',
        'critical', command));
    }

    // High: uses without SHA pinning (uses @v* tag instead of @sha)
    const usesEntries = [...content.matchAll(/uses:\s*([^\s#]+)/g)];
    for (const m of usesEntries) {
      const ref = m[1];
      // SHA pins are 40-char hex after @
      if (/@v\d/.test(ref) && !/@[0-9a-f]{40}/.test(ref)) {
        signals.push(createSignal(filePath, this.language, 'dependency-confusion', 'unpinned-action',
          `Action "${ref}" uses tag ref instead of SHA pin — vulnerable to tag mutation`,
          'high', ref));
      }
    }

    // High: overly permissive write-all permissions
    if (/permissions:\s*write-all/.test(content)) {
      signals.push(createSignal(filePath, this.language, 'suspicious-metadata', 'write-all-permissions',
        'Workflow requests write-all permissions — excessive privilege scope',
        'high'));
    }

    return signals;
  }
}
