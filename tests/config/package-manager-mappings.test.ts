import { describe, it, expect } from 'vitest';
import {
  PACKAGE_MANAGER_MAPPINGS,
  LOCK_FILES,
  detectPackageManager,
  isLockFile,
} from '../../src/config/package-manager-mappings.js';

describe('detectPackageManager', () => {
  it('matches exact file names, case-insensitively', () => {
    expect(detectPackageManager('package.json', 'javascript')).toBe('npm');
    expect(detectPackageManager('yarn.lock', 'javascript')).toBe('yarn');
    expect(detectPackageManager('Pipfile.lock', 'python')).toBe('pip');
    expect(detectPackageManager('POM.XML', 'java')).toBe('maven');
    expect(detectPackageManager('gradle.lockfile', 'java')).toBe('gradle');
    expect(detectPackageManager('go.sum', 'go')).toBe('go-modules');
    expect(detectPackageManager('description', 'r')).toBe('cran');
    expect(detectPackageManager('Dockerfile', 'docker')).toBe('docker');
  });

  it('matches exact file names at the end of a path', () => {
    expect(detectPackageManager('services/api/go.mod', 'go')).toBe('go-modules');
    expect(detectPackageManager('/repo/Cargo.lock', 'rust')).toBe('cargo');
  });

  it('does not match a file name that only ends with a known name', () => {
    // "dev-requirements.txt" is not "requirements.txt"
    expect(detectPackageManager('dev-requirements.txt', 'python')).toBe('python');
  });

  it('matches *.ext patterns by extension', () => {
    expect(detectPackageManager('App.csproj', 'dotNet')).toBe('nuget');
    expect(detectPackageManager('Lib.FSPROJ', 'dotNet')).toBe('nuget');
    expect(detectPackageManager('MyLib.podspec', 'cocoa')).toBe('cocoapods');
    expect(detectPackageManager('toolchain.cmake', 'c')).toBe('cmake');
    expect(detectPackageManager('main.tf', 'terraform')).toBe('terraform');
    expect(detectPackageManager('api.dockerfile', 'docker')).toBe('docker');
  });

  it('matches prefix*suffix path globs', () => {
    expect(detectPackageManager('.github/workflows/ci.yml', 'github-actions')).toBe('github-actions');
    expect(detectPackageManager('.github/workflows/release.YAML', 'github-actions')).toBe('github-actions');
    // Wrong directory or wrong extension → no match
    expect(detectPackageManager('.github/actions/ci.yml', 'yaml')).toBe('yaml');
    expect(detectPackageManager('.github/workflows/readme.md', 'unknown-lang')).toBe('unknown-lang');
  });

  it('prefers the first mapping that lists a file', () => {
    // pyproject.toml appears only under poetry; Pipfile under pip
    expect(detectPackageManager('pyproject.toml', 'python')).toBe('poetry');
    expect(detectPackageManager('Pipfile', 'python')).toBe('pip');
  });

  it('falls back to the language when nothing matches', () => {
    expect(detectPackageManager('stack.yaml', 'haskell')).toBe('haskell');
    expect(detectPackageManager('', 'misc')).toBe('misc');
  });

  it('every mapping has at least one pattern and one language', () => {
    for (const [pm, info] of Object.entries(PACKAGE_MANAGER_MAPPINGS)) {
      expect(info.filePatterns.length, pm).toBeGreaterThan(0);
      expect(info.languages.length, pm).toBeGreaterThan(0);
    }
  });
});

describe('isLockFile', () => {
  it('recognises lock files by base name', () => {
    expect(isLockFile('package-lock.json')).toBe(true);
    expect(isLockFile('frontend/yarn.lock')).toBe(true);
    expect(isLockFile('/abs/path/go.sum')).toBe(true);
    expect(isLockFile('.terraform.lock.hcl')).toBe(true);
    expect(isLockFile('Cargo.lock')).toBe(true);
  });

  it('also accepts a lowercased match', () => {
    // LOCK_FILES lists "pipfile.lock" in lowercase only
    expect(isLockFile('Pipfile.lock')).toBe(true);
    expect(isLockFile('GEMFILE.LOCK')).toBe(true);
  });

  it('rejects manifests and unknown files', () => {
    expect(isLockFile('package.json')).toBe(false);
    expect(isLockFile('go.mod')).toBe(false);
    expect(isLockFile('locks/notes.txt')).toBe(false);
    expect(isLockFile('')).toBe(false);
  });

  it('only accepts the exact base name, not a suffix', () => {
    expect(isLockFile('my-package-lock.json')).toBe(false);
    expect(LOCK_FILES.has('packages.lock.json')).toBe(true);
  });
});
