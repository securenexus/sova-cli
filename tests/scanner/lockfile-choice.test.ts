import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chooseJsLockfiles } from '../../src/scanner/lockfile-choice.js';

const tmp = mkdtempSync(join(tmpdir(), 'sova-lockchoice-'));

function project(name: string, pkg: Record<string, unknown>, files: Record<string, string>): string {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  for (const [f, body] of Object.entries(files)) writeFileSync(join(dir, f), body);
  return dir;
}

const npmLock = (deps: string[]) =>
  JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: Object.fromEntries(deps.map((d) => [d, '1.0.0'])) } } });
const pnpmLock = (deps: string[]) =>
  ["lockfileVersion: '9.0'", 'importers:', '  .:', '    dependencies:', ...deps.flatMap((d) => [`      ${d}:`, '        specifier: 1.0.0', '        version: 1.0.0'])].join('\n');

describe('one lockfile per JavaScript project folder', () => {
  it('keeps the lockfile that matches package.json and skips a stale one', () => {
    const dir = project('stale-pnpm', { dependencies: { next: '1', react: '1' } }, {
      'package-lock.json': npmLock(['next', 'react']),
      'pnpm-lock.yaml': pnpmLock(['nuxt', 'vue', 'react']),
    });
    const files = [join(dir, 'package.json'), join(dir, 'package-lock.json'), join(dir, 'pnpm-lock.yaml')];
    const { keep, skipped } = chooseJsLockfiles(files);
    expect(keep).toEqual([join(dir, 'package.json'), join(dir, 'package-lock.json')]);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ file: join(dir, 'pnpm-lock.yaml'), kept: join(dir, 'package-lock.json') });
  });

  it('follows packageManager when package.json names one', () => {
    const dir = project('says-pnpm', { packageManager: 'pnpm@9.1.0', dependencies: { next: '1' } }, {
      'package-lock.json': npmLock(['next']),
      'pnpm-lock.yaml': pnpmLock(['next']),
    });
    const { keep } = chooseJsLockfiles([join(dir, 'package-lock.json'), join(dir, 'pnpm-lock.yaml')]);
    expect(keep).toEqual([join(dir, 'pnpm-lock.yaml')]);
  });

  it('breaks a tie with the newer file', () => {
    const dir = project('tie', { dependencies: { next: '1' } }, {
      'package-lock.json': npmLock(['next']),
      'pnpm-lock.yaml': pnpmLock(['next']),
    });
    utimesSync(join(dir, 'package-lock.json'), new Date(2020, 0, 1), new Date(2020, 0, 1));
    const { keep } = chooseJsLockfiles([join(dir, 'package-lock.json'), join(dir, 'pnpm-lock.yaml')]);
    expect(keep).toEqual([join(dir, 'pnpm-lock.yaml')]);
  });

  it('leaves a folder with one lockfile, and separate folders, alone', () => {
    const a = project('only-npm', { dependencies: { x: '1' } }, { 'package-lock.json': npmLock(['x']) });
    const b = project('only-pnpm', { dependencies: { y: '1' } }, { 'pnpm-lock.yaml': pnpmLock(['y']) });
    const files = [join(a, 'package-lock.json'), join(b, 'pnpm-lock.yaml')];
    expect(chooseJsLockfiles(files)).toEqual({ keep: files, skipped: [] });
  });
});
