/**
 * Docker security signal detection (Dockerfile, docker-compose.yml).
 */

import type { SecuritySignal, ISignalDetector } from '../types.js';
import { createSignal } from '../types.js';
import { isPipedRemoteExec, splitLines } from './shell-pipe.js';

const COMPOSE_EXT = /\.ya?ml$/;

/** Dockerfile, Dockerfile.prod, app.dockerfile — mirrors language-files.ts. */
function isDockerfile(name: string): boolean {
  return name.startsWith('Dockerfile') || name.toLowerCase().endsWith('.dockerfile');
}

/** docker-compose.yml, docker-compose.override.yaml, compose.yml. */
function isCompose(name: string): boolean {
  return (name.startsWith('docker-compose') || name.startsWith('compose.')) && COMPOSE_EXT.test(name);
}

/**
 * Logical Dockerfile instructions: `\` continuations joined, comment lines dropped
 * (Docker strips them, including inside a continued instruction).
 */
function instructions(content: string): string[] {
  const out: string[] = [];
  let buf = '';
  for (const raw of splitLines(content)) {
    const line = raw.trim();
    if (line.startsWith('#')) continue;
    if (line.endsWith('\\')) { buf += line.slice(0, -1) + ' '; continue; }
    const full = buf + line;
    buf = '';
    if (full) out.push(full);
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

export class DockerSignals implements ISignalDetector {
  language = 'docker';

  detect(filePath: string, content: string): SecuritySignal[] {
    const name = filePath.split('/').pop() ?? '';
    // Plain string checks: /docker-compose.*\.ya?ml$/ was polynomial on long names (CodeQL js/polynomial-redos).
    if (isDockerfile(name)) return this.detectDockerfile(filePath, content);
    if (isCompose(name)) return this.detectCompose(filePath, content);
    return [];
  }

  private detectDockerfile(filePath: string, content: string): SecuritySignal[] {
    const signals: SecuritySignal[] = [];

    // Critical: piped remote execution (curl/wget | bash)
    const pipedExec = instructions(content).find(i => /^RUN\s/i.test(i) && isPipedRemoteExec(i.slice(4)));
    if (pipedExec) {
      signals.push(createSignal(filePath, this.language, 'install-script', 'piped-remote-exec',
        'Dockerfile pipes remote content to shell — executes arbitrary code',
        'critical', pipedExec));
    }

    // Critical: ADD from remote URL
    const addUrl = content.match(/^ADD\s+https?:\/\/\S+/m);
    if (addUrl) {
      signals.push(createSignal(filePath, this.language, 'install-script', 'add-remote-url',
        'ADD fetches remote content without checksum verification',
        'critical', addUrl[0]));
    }

    // High: running as root (last USER is root, or no USER directive at all)
    const userDirectives = [...content.matchAll(/^USER\s+(\S+)/gm)];
    if (userDirectives.length === 0) {
      signals.push(createSignal(filePath, this.language, 'suspicious-metadata', 'no-user-directive',
        'Dockerfile has no USER directive — container runs as root',
        'high'));
    } else {
      const lastUser = userDirectives[userDirectives.length - 1][1];
      if (lastUser === 'root') {
        signals.push(createSignal(filePath, this.language, 'suspicious-metadata', 'runs-as-root',
          'Dockerfile final USER is root — container runs with full privileges',
          'high', `USER ${lastUser}`));
      }
    }

    return signals;
  }

  private detectCompose(filePath: string, content: string): SecuritySignal[] {
    const signals: SecuritySignal[] = [];

    // Critical: privileged containers
    if (/privileged:\s*true/m.test(content)) {
      signals.push(createSignal(filePath, this.language, 'suspicious-metadata', 'privileged-container',
        'docker-compose service runs in privileged mode — full host access',
        'critical'));
    }

    return signals;
  }
}
