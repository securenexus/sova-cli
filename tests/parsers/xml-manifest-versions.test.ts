/**
 * Regression: XML manifests must keep version strings exactly as written.
 * The previous XML library coerced numeric-looking text, so `2.0` became `2`
 * and `1.10` became `1.1` in the generated manifest.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JavaParser } from '../../src/parsers/java-parser.js';
import { DotNetParser } from '../../src/parsers/dotnet-parser.js';

const dir = mkdtempSync(join(tmpdir(), 'sova-xml-versions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const write = (name: string, content: string) => {
  const p = join(dir, name);
  writeFileSync(p, content);
  return p;
};

const versions = (deps: Array<{ name: string; version: string }>) =>
  Object.fromEntries(deps.map(d => [d.name, d.version]));

describe('pom.xml versions are preserved verbatim', () => {
  it('keeps 2.0, 1.10 and 007 and resolves numeric-looking properties as strings', async () => {
    const pom = write('pom.xml', `<?xml version="1.0"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <artifactId>demo</artifactId>
  <version>2.0</version>
  <properties><lib.version>1.10</lib.version></properties>
  <dependencies>
    <dependency><groupId>g</groupId><artifactId>a</artifactId><version>2.0</version></dependency>
    <dependency><groupId>g</groupId><artifactId>b</artifactId><version>\${lib.version}</version></dependency>
    <dependency><groupId>g</groupId><artifactId>c</artifactId><version>007</version></dependency>
    <dependency><groupId>g</groupId><artifactId>d</artifactId><version>\${project.version}</version></dependency>
  </dependencies>
</project>`);
    const r = await new JavaParser().parse('java', pom);
    expect(r.projectVersion).toBe('2.0');
    expect(versions(r.dependencies)).toMatchObject({ 'g:a': '2.0', 'g:b': '1.10', 'g:c': '007', 'g:d': '2.0' });
  });

  it('decodes entities in coordinates', async () => {
    const pom = write('pom.xml', `<project><dependencies>
      <dependency><groupId>g</groupId><artifactId>a&amp;b</artifactId><version>1.0</version></dependency>
    </dependencies></project>`);
    const r = await new JavaParser().parse('java', pom);
    expect(r.dependencies.map(d => d.name)).toContain('g:a&b');
  });

  it('returns an empty result for a malformed pom instead of throwing', async () => {
    const r = await new JavaParser().parse('java', write('pom.xml', '<project><dependencies>'));
    expect(r.dependencies).toEqual([]);
  });
});

describe('.csproj versions are preserved verbatim', () => {
  it('keeps child-element and property versions as written', async () => {
    const csproj = write('App.csproj', `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><LibVersion>3.10</LibVersion></PropertyGroup>
  <ItemGroup>
    <PackageReference Include="A" Version="2.0" />
    <PackageReference Include="B"><Version>3.0</Version></PackageReference>
    <PackageReference Include="C" Version="$(LibVersion)" />
  </ItemGroup>
</Project>`);
    const r = await new DotNetParser().parse('dotNet', csproj);
    expect(versions(r.dependencies)).toMatchObject({ A: '2.0', B: '3.0', C: '3.10' });
  });
});
