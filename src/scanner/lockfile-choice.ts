/**
 * One lockfile per JavaScript project folder.
 *
 * A folder can carry more than one lockfile: a project that moved from pnpm to npm often keeps
 * the old pnpm-lock.yaml. Parsing both merges two different dependency trees, and the stale one
 * can be most of the result (a site with 27 declared dependencies scanned as 974). So when a
 * folder has several, keep the one that describes package.json:
 *
 *   1. the package manager package.json names ("packageManager": "pnpm@9.1.0"), if its lockfile
 *      is there;
 *   2. otherwise the lockfile whose own top-level dependencies best match package.json's
 *      (Jaccard overlap of names; yarn.lock, which has no root entry, by how many it contains);
 *   3. a tie goes to the most recently modified file.
 */

import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readJsonSafe } from '../utils/file-reader.js';

const LOCKFILE_MANAGER: Record<string, string> = {
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'bun.lock': 'bun',
  'bun.lockb': 'bun',
};
const ROOT_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'];

export interface SkippedLockfile {
  file: string;
  kept: string;
  reason: string;
}

/** The JavaScript files to parse, with every losing lockfile removed, and why each was. */
export function chooseJsLockfiles(paths: string[]): { keep: string[]; skipped: SkippedLockfile[] } {
  const byDir = new Map<string, string[]>();
  for (const p of paths) {
    if (!(basename(p).toLowerCase() in LOCKFILE_MANAGER)) continue;
    byDir.set(dirname(p), [...(byDir.get(dirname(p)) ?? []), p]);
  }
  const skipped: SkippedLockfile[] = [];
  for (const [dir, locks] of byDir) {
    if (locks.length < 2) continue;
    const pkg = readJsonSafe(join(dir, 'package.json')) as Record<string, unknown> | null;
    const declared = new Set(ROOT_SECTIONS.flatMap((s) => Object.keys((pkg?.[s] as Record<string, unknown>) ?? {})));
    const named = String(pkg?.['packageManager'] ?? '').split('@')[0];
    const byManager = locks.filter((l) => LOCKFILE_MANAGER[basename(l).toLowerCase()] === named);
    let kept: string;
    let reason: string;
    if (named && byManager.length) {
      kept = newest(byManager);
      reason = `package.json says packageManager ${named}`;
    } else {
      const scored = locks.map((l) => ({ l, score: matchScore(l, declared) })).sort(
        (a, b) => b.score - a.score || mtime(b.l) - mtime(a.l),
      );
      kept = scored[0]!.l;
      reason = declared.size
        ? `it matches package.json best (${Math.round(scored[0]!.score * 100)}%)`
        : 'it is the most recently modified';
    }
    for (const l of locks) if (l !== kept) skipped.push({ file: l, kept, reason });
  }
  const drop = new Set(skipped.map((s) => s.file));
  return { keep: paths.filter((p) => !drop.has(p)), skipped };
}

/** How well a lockfile's own top-level dependencies match package.json's, 0..1. */
export function matchScore(lockPath: string, declared: Set<string>): number {
  if (!declared.size) return 0;
  const direct = rootDependencyNames(lockPath);
  if (direct === null) {
    // No root entry (yarn.lock, bun): how many of package.json's names it contains at all.
    const text = readText(lockPath);
    let found = 0;
    for (const name of declared) if (text.includes(`${name}@`)) found++;
    return (found / declared.size) * 0.9; // a weaker signal than a real root match
  }
  let both = 0;
  for (const n of direct) if (declared.has(n)) both++;
  const union = new Set([...direct, ...declared]).size;
  return union ? both / union : 0;
}

/** The names a lockfile records as the project's own dependencies; null when it has no root entry. */
function rootDependencyNames(lockPath: string): Set<string> | null {
  const name = basename(lockPath).toLowerCase();
  try {
    if (name === 'package-lock.json' || name === 'npm-shrinkwrap.json') {
      const lock = readJsonSafe(lockPath) as Record<string, unknown> | null;
      const root = (lock?.['packages'] as Record<string, Record<string, unknown>> | undefined)?.[''];
      if (root) return new Set(ROOT_SECTIONS.flatMap((s) => Object.keys((root[s] as Record<string, unknown>) ?? {})));
      const v1 = lock?.['dependencies'] as Record<string, Record<string, unknown>> | undefined;
      // v1 has no root entry: its top level is every hoisted package, a superset of the direct
      // ones, so the overlap is lower than a v2 file's but still comparable between candidates.
      return v1 ? new Set(Object.keys(v1)) : null;
    }
    if (name === 'pnpm-lock.yaml') {
      const lock = parseYaml(readText(lockPath)) as Record<string, unknown> | null;
      const importers = lock?.['importers'] as Record<string, Record<string, unknown>> | undefined;
      const root = importers?.['.'] ?? lock;
      return new Set(ROOT_SECTIONS.flatMap((s) => Object.keys((root?.[s] as Record<string, unknown>) ?? {})));
    }
  } catch {
    return new Set();
  }
  return null;
}

function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function mtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

function newest(paths: string[]): string {
  return [...paths].sort((a, b) => mtime(b) - mtime(a))[0]!;
}
