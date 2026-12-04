import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { GoParser } from '../../src/parsers/go-parser.js';

const parser = new GoParser();
const tmp = mkdtempSync(join(tmpdir(), 'sova-go-fmt-'));

/** Write `file` with `body` into a fresh subdirectory and return its path. */
function write(dir: string, file: string, body: string): string {
  const d = join(tmp, dir);
  mkdirSync(d, { recursive: true });
  const p = join(d, file);
  writeFileSync(p, body);
  return p;
}

const keys = (r: { dependencies: { key: string }[] }) => r.dependencies.map(d => d.key);

describe('GoParser — go.mod directives', () => {
  it('reads require blocks only; replace, exclude, retract and tool blocks are not dependencies', async () => {
    const p = write('mod-directives', 'go.mod', [
      'module example.com/svc',
      '',
      'go 1.23.0',
      '',
      'toolchain go1.23.4',
      '',
      'require (',
      '\tgithub.com/google/uuid v1.6.0',
      '\t// a comment line inside the block',
      '',
      '\tgolang.org/x/sync v0.10.0 // indirect',
      '\tgithub.com/legacy/lib v2.0.0+incompatible',
      '\tgithub.com/pseudo/mod v0.0.0-20241104001025-71ed71b4faf9',
      '\tlonely-token',
      ')',
      '',
      'replace (',
      '\tgithub.com/google/uuid => github.com/fork/uuid v1.6.1',
      '\texample.com/local => ../local',
      ')',
      'replace github.com/pseudo/mod => github.com/pseudo/mod v0.1.0',
      '',
      'exclude (',
      '\tgolang.org/x/sync v0.9.0',
      ')',
      'exclude golang.org/x/text v0.3.0',
      '',
      'retract [v1.0.0, v1.0.5]',
      '',
      'tool (',
      '\tgolang.org/x/tools/cmd/stringer',
      ')',
      '',
      'require github.com/stretchr/testify v1.10.0 // indirect',
      'require onlyonetoken',
    ].join('\n'));
    const r = await parser.parse('go', p);
    expect(r.projectName).toBe('example.com/svc');
    expect(r.projectVersion).toBe('1.23.0');
    expect(keys(r)).toEqual([
      'github.com/google/uuid_:_1.6.0',
      'golang.org/x/sync_:_0.10.0',
      'github.com/legacy/lib_:_2.0.0',
      'github.com/pseudo/mod_:_0.0.0-20241104001025-71ed71b4faf9',
      'github.com/stretchr/testify_:_1.10.0',
    ]);
    expect(r.dependencies[0]).toMatchObject({
      name: 'github.com/google/uuid', version: '1.6.0', scope: 'runtime',
      purl: 'pkg:golang/github.com/google/uuid@1.6.0',
    });
  });

  it('handles CRLF line endings and a file with no module or go line', async () => {
    const crlf = await parser.parse('go', write('mod-crlf', 'go.mod',
      ['module example.com/win', 'go 1.22', 'require (', '\tgithub.com/google/uuid v1.6.0', ')', ''].join('\r\n')));
    expect(crlf.projectName).toBe('example.com/win');
    expect(keys(crlf)).toEqual(['github.com/google/uuid_:_1.6.0']);

    const bare = await parser.parse('go', write('mod-bare', 'go.mod', 'require golang.org/x/mod v0.22.0\n'));
    expect(bare.projectName).toBe('');
    expect(bare.projectVersion).toBe('');
    expect(keys(bare)).toEqual(['golang.org/x/mod_:_0.22.0']);
  });

  it('returns an empty manifest result for an empty go.mod', async () => {
    const r = await parser.parse('go', write('mod-empty', 'go.mod', ''));
    expect(r.dependencies).toEqual([]);
    expect(r.fileType).toBe('manifest');
  });
});

describe('GoParser — go.sum', () => {
  it('emits each module version once, merging /go.mod hash lines and stripping +incompatible', async () => {
    const p = write('sum-basic', 'go.sum', [
      'github.com/google/uuid v1.6.0 h1:NIvaJDMOsjHA8n1jAhLSgzrAzy1Hgr+hNrb57e+94F0=',
      'github.com/google/uuid v1.6.0/go.mod h1:TIyPZe4MgqvfeYDBFedMoGGpEw/LqOeaOT+nhxU+yHo=',
      'golang.org/x/sync v0.10.0/go.mod h1:Czt+wKu1gCyEFDUtn0jG5QVvpJ6rzVqr5aXyt9drQfk=',
      'github.com/legacy/lib v2.0.0+incompatible h1:abc=',
      '',
      'malformed-line-with-two v1.0.0',
      '   ',
    ].join('\n'));
    const r = await parser.parse('go', p);
    expect(r.fileType).toBe('lockfile');
    expect(r.packageManager).toBe('go-modules');
    expect(keys(r)).toEqual([
      'github.com/google/uuid_:_1.6.0',
      'golang.org/x/sync_:_0.10.0',
      'github.com/legacy/lib_:_2.0.0',
    ]);
    expect(r.dependencies.every(d => d.scope === 'runtime')).toBe(true);
  });

  it('keeps distinct versions of the same module', async () => {
    const r = await parser.parse('go', write('sum-versions', 'go.sum', [
      'golang.org/x/text v0.20.0 h1:a=',
      'golang.org/x/text v0.21.0 h1:b=',
    ].join('\n')));
    expect(keys(r)).toEqual(['golang.org/x/text_:_0.20.0', 'golang.org/x/text_:_0.21.0']);
  });

  it('returns empty for an empty or missing go.sum', async () => {
    const empty = await parser.parse('go', write('sum-empty', 'go.sum', ''));
    expect(empty.dependencies).toEqual([]);
    expect(empty.fileType).toBe('lockfile');
    const missing = await parser.parse('go', join(tmp, 'nope', 'go.sum'));
    expect(missing.dependencies).toEqual([]);
  });
});
