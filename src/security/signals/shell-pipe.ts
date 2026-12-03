/**
 * Linear-time detection of "download piped to a shell" (curl ... | bash).
 *
 * Scans one shell command at a time. Every regex here is anchored on a fixed
 * token and has no nested or adjacent overlapping quantifiers, so running it on
 * attacker-controlled file content cannot backtrack polynomially (ReDoS).
 */

/** First `curl`/`wget` invoked as a command word. */
const FETCHER = /(?:^|[^\w-])(?:curl|wget)\s/;

/**
 * A pipe into a shell interpreter, optionally through `sudo [-flags]`.
 * `\b` after the shell name keeps `| sha256sum` / `| shellcheck` out.
 */
const PIPE_TO_SHELL = /\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:ba|z|da|k)?sh\b/;

/** True when `command` downloads with curl/wget and pipes into a shell afterwards. */
export function isPipedRemoteExec(command: string): boolean {
  const fetch = FETCHER.exec(command);
  if (!fetch) return false;
  return PIPE_TO_SHELL.test(command.slice(fetch.index + fetch[0].length));
}

/** Split into lines, tolerating CRLF. */
export function splitLines(content: string): string[] {
  return content.split(/\r?\n/);
}

/** Width of leading spaces/tabs. */
export function indentOf(line: string): number {
  let i = 0;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++;
  return i;
}
