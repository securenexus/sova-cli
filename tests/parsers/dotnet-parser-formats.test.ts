import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DotNetParser } from '../../src/parsers/dotnet-parser.js';

const parser = new DotNetParser();
const tmp = mkdtempSync(join(tmpdir(), 'sova-dotnet-fmt-'));

/** Write `file` with `body` into a fresh subdirectory and return its path. */
function write(dir: string, file: string, body: string): string {
  const d = join(tmp, dir);
  mkdirSync(d, { recursive: true });
  const p = join(d, file);
  writeFileSync(p, body);
  return p;
}

const keys = (r: { dependencies: { key: string }[] }) => r.dependencies.map(d => d.key);

describe('DotNetParser — packages.config', () => {
  it('extracts id/version, skips entries without id', async () => {
    const p = write('pc-basic', 'packages.config', [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<packages>',
      '  <package id="Newtonsoft.Json" version="13.0.3" targetFramework="net48" />',
      '  <package version="1.0.0" />',
      '  <package id="Serilog" />',
      '</packages>',
    ].join('\n'));
    const r = await parser.parse('dotNet', p);
    expect(keys(r)).toEqual(['Newtonsoft.Json_:_13.0.3', 'Serilog_:_']);
    expect(r.dependencies[0]).toMatchObject({ name: 'Newtonsoft.Json', version: '13.0.3', scope: 'runtime', purl: 'pkg:nuget/Newtonsoft.Json@13.0.3' });
  });

  it('returns empty for malformed XML, missing root, or no package elements', async () => {
    for (const [dir, body] of [
      ['pc-bad', '<packages><package id="A" version="1"'],
      ['pc-noroot', '<other><package id="A" version="1.0.0" /></other>'],
      ['pc-empty', '<packages></packages>'],
      ['pc-blank', ''],
    ]) {
      const r = await parser.parse('dotNet', write(dir, 'packages.config', body));
      expect(r.dependencies).toEqual([]);
      expect(r.packageManager).toBe('nuget');
    }
  });
});

describe('DotNetParser — project files', () => {
  it('reads Include/Update, attribute and child Version, and resolves $(Property)', async () => {
    const p = write('csproj-full', 'App.csproj', [
      '<Project Sdk="Microsoft.NET.Sdk">',
      '  <PropertyGroup>',
      '    <TargetFramework>net8.0</TargetFramework>',
      '    <SerilogVersion>3.1.1</SerilogVersion>',
      '  </PropertyGroup>',
      '  <PropertyGroup Condition="\'$(Configuration)\' == \'Release\'">',
      '    <Optimize>true</Optimize>',
      '  </PropertyGroup>',
      '  <ItemGroup>',
      '    <PackageReference Include="Serilog" Version="$(SerilogVersion)" />',
      '    <PackageReference Include="Polly">',
      '      <Version>8.4.2</Version>',
      '    </PackageReference>',
      '    <PackageReference Update="Microsoft.Extensions.Logging" Version="8.0.1" />',
      '    <PackageReference Include="Unresolved" Version="$(MissingProp)" />',
      '    <PackageReference Version="1.0.0" />',
      '  </ItemGroup>',
      '  <ItemGroup>',
      '    <Compile Include="Program.cs" />',
      '  </ItemGroup>',
      '</Project>',
    ].join('\n'));
    const r = await parser.parse('dotNet', p);
    expect(r.fileType).toBe('manifest');
    expect(keys(r)).toEqual([
      'Serilog_:_3.1.1',
      'Polly_:_8.4.2',
      'Microsoft.Extensions.Logging_:_8.0.1',
      'Unresolved_:_$(MissingProp)',
    ]);
  });

  it('supports .fsproj and .vbproj extensions', async () => {
    const body = '<Project><ItemGroup><PackageReference Include="FSharp.Core" Version="8.0.400" /></ItemGroup></Project>';
    for (const file of ['Lib.fsproj', 'Lib.vbproj']) {
      const r = await parser.parse('dotNet', write(`proj-${file}`, file, body));
      expect(keys(r)).toEqual(['FSharp.Core_:_8.0.400']);
    }
  });

  it('returns empty when there is no Project root, no ItemGroup, or the XML is malformed', async () => {
    for (const [dir, body] of [
      ['csproj-noroot', '<Foo><ItemGroup><PackageReference Include="A" Version="1.0.0" /></ItemGroup></Foo>'],
      ['csproj-noitems', '<Project><PropertyGroup><X>1</X></PropertyGroup></Project>'],
      ['csproj-bad', '<Project><ItemGroup>'],
    ]) {
      const r = await parser.parse('dotNet', write(dir, 'App.csproj', body));
      expect(r.dependencies).toEqual([]);
    }
  });
});

describe('DotNetParser — packages.lock.json', () => {
  it('emits each resolved package once and builds a graph with resolved child versions', async () => {
    const p = write('lock-graph', 'packages.lock.json', JSON.stringify({
      version: 1,
      dependencies: {
        'net8.0': {
          'Serilog.Sinks.Console': {
            type: 'Direct',
            requested: '[5.0.1, )',
            resolved: '5.0.1',
            dependencies: { Serilog: '3.1.0' },
          },
          Serilog: { type: 'Transitive', resolved: '3.1.1' },
          'Some.Child.Only.Range': {
            type: 'Transitive',
            resolved: '1.0.0',
            dependencies: { 'Not.In.Lock': '2.0.0', SERILOG: '3.0.0' },
          },
          'Empty.Deps': { type: 'Transitive', resolved: '1.2.0', dependencies: {} },
          MyLibrary: { type: 'Project', dependencies: { Serilog: '[3.1.1, )' } },
          Broken: null,
        },
        'net6.0': null,
      },
    }));
    const r = await parser.parse('dotNet', p);
    expect(r.fileType).toBe('lockfile');
    expect(keys(r)).toEqual([
      'Serilog.Sinks.Console_:_5.0.1',
      'Serilog_:_3.1.1',
      'Some.Child.Only.Range_:_1.0.0',
      'Empty.Deps_:_1.2.0',
    ]);
    expect(r.additionalDependencies).toEqual({
      // Child version comes from the lock's resolved entry, not the requested range
      'Serilog.Sinks.Console_:_5.0.1': ['Serilog_:_3.1.1'],
      // Unknown child falls back to its range; lookup is case-insensitive
      'Some.Child.Only.Range_:_1.0.0': ['Not.In.Lock_:_2.0.0', 'SERILOG_:_3.1.1'],
    });
  });

  it('dedupes packages repeated across target frameworks', async () => {
    const entry = { type: 'Direct', resolved: '13.0.3' };
    const p = write('lock-multi-same', 'packages.lock.json', JSON.stringify({
      version: 1,
      dependencies: { 'net6.0': { 'Newtonsoft.Json': entry }, 'net8.0': { 'Newtonsoft.Json': entry } },
    }));
    const r = await parser.parse('dotNet', p);
    expect(keys(r)).toEqual(['Newtonsoft.Json_:_13.0.3']);
  });

  it('resolves child versions within the same target framework', async () => {
    // Multi-targeted projects routinely resolve different versions per framework.
    const p = write('lock-multi-tfm', 'packages.lock.json', JSON.stringify({
      version: 1,
      dependencies: {
        'net6.0': {
          'Microsoft.Extensions.Logging': {
            type: 'Direct', resolved: '6.0.0',
            dependencies: { 'Microsoft.Extensions.Primitives': '6.0.0' },
          },
          'Microsoft.Extensions.Primitives': { type: 'Transitive', resolved: '6.0.0' },
        },
        'net8.0': {
          'Microsoft.Extensions.Logging': {
            type: 'Direct', resolved: '8.0.1',
            dependencies: { 'Microsoft.Extensions.Primitives': '8.0.0' },
          },
          'Microsoft.Extensions.Primitives': { type: 'Transitive', resolved: '8.0.0' },
        },
      },
    }));
    const r = await parser.parse('dotNet', p);
    expect(r.additionalDependencies).toEqual({
      'Microsoft.Extensions.Logging_:_6.0.0': ['Microsoft.Extensions.Primitives_:_6.0.0'],
      'Microsoft.Extensions.Logging_:_8.0.1': ['Microsoft.Extensions.Primitives_:_8.0.0'],
    });
  });

  it('returns empty for invalid JSON or a missing dependencies object', async () => {
    for (const [dir, body] of [
      ['lock-invalid', '{ not json'],
      ['lock-nodeps', JSON.stringify({ version: 1 })],
      ['lock-depsstring', JSON.stringify({ version: 1, dependencies: 'oops' })],
    ]) {
      const r = await parser.parse('dotNet', write(dir, 'packages.lock.json', body));
      expect(r.dependencies).toEqual([]);
      expect(r.additionalDependencies).toEqual({});
      expect(r.fileType).toBe('lockfile');
    }
  });
});

describe('DotNetParser — .nuspec', () => {
  it('reads metadata, direct dependencies and framework groups, taking the lower bound of ranges', async () => {
    const p = write('nuspec-full', 'My.Package.nuspec', [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<package xmlns="http://schemas.microsoft.com/packaging/2013/05/nuspec.xsd">',
      '  <metadata>',
      '    <id>My.Package</id>',
      '    <version>2.1.0</version>',
      '    <licenseUrl>https://licenses.nuget.org/MIT</licenseUrl>',
      '    <dependencies>',
      '      <dependency id="Newtonsoft.Json" version="[13.0.3, 14.0.0)" />',
      '      <dependency id="Exact.Pin" version="[1.2.3]" />',
      '      <dependency id="No.Version" />',
      '      <dependency version="9.9.9" />',
      '      <group targetFramework="net8.0">',
      '        <dependency id="Microsoft.Extensions.Logging" version="8.0.1" exclude="Build,Analyzers" />',
      '        <dependency id="Polly" version="8.4.2" />',
      '      </group>',
      '      <group targetFramework="netstandard2.0">',
      '        <dependency id="System.Text.Json" version="8.0.5" />',
      '      </group>',
      '      <group targetFramework="net48" />',
      '    </dependencies>',
      '  </metadata>',
      '</package>',
    ].join('\n'));
    const r = await parser.parse('dotNet', p);
    expect(r.fileType).toBe('manifest');
    expect(r.projectName).toBe('My.Package');
    expect(r.projectVersion).toBe('2.1.0');
    expect(r.license).toBe('https://licenses.nuget.org/MIT');
    expect(keys(r)).toEqual([
      'Newtonsoft.Json_:_13.0.3',
      'Exact.Pin_:_1.2.3',
      'No.Version_:_',
      'Microsoft.Extensions.Logging_:_8.0.1',
      'Polly_:_8.4.2',
      'System.Text.Json_:_8.0.5',
    ]);
    for (const d of r.dependencies) expect(d.scope).toBe('runtime');
  });

  it('reads a <license type="expression"> element as its SPDX text', async () => {
    const p = write('nuspec-license', 'Lic.nuspec', [
      '<package><metadata>',
      '  <id>Lic</id><version>1.0.0</version>',
      '  <license type="expression">MIT</license>',
      '</metadata></package>',
    ].join('\n'));
    const r = await parser.parse('dotNet', p);
    expect(r.license).toBe('MIT');
    expect(r.dependencies).toEqual([]);
  });

  it('reads a plain <license> element', async () => {
    const p = write('nuspec-license-plain', 'Lic.nuspec',
      '<package><metadata><id>Lic</id><version>1.0.0</version><license>Apache-2.0</license></metadata></package>');
    const r = await parser.parse('dotNet', p);
    expect(r.license).toBe('Apache-2.0');
  });

  it('handles metadata without dependencies, and missing package/metadata elements', async () => {
    const noDeps = await parser.parse('dotNet', write('nuspec-nodeps', 'A.nuspec',
      '<package><metadata><id>A</id><version>1.0.0</version></metadata></package>'));
    expect(noDeps.projectName).toBe('A');
    expect(noDeps.license).toBe('');
    expect(noDeps.dependencies).toEqual([]);

    for (const [dir, body] of [
      ['nuspec-nopkg', '<other><metadata><id>A</id></metadata></other>'],
      ['nuspec-nometa', '<package><files /></package>'],
      ['nuspec-bad', '<package><metadata>'],
    ]) {
      const r = await parser.parse('dotNet', write(dir, 'A.nuspec', body));
      expect(r.dependencies).toEqual([]);
      expect(r.projectName).toBe('');
    }
  });
});

describe('DotNetParser — .deps.json', () => {
  it('extracts packages from libraries and targets, skipping the project itself', async () => {
    const p = write('deps-full', 'MyApp.deps.json', JSON.stringify({
      runtimeTarget: { name: '.NETCoreApp,Version=v8.0', signature: '' },
      targets: {
        '.NETCoreApp,Version=v8.0': {
          'MyApp/1.0.0': { dependencies: { 'Newtonsoft.Json': '13.0.3' } },
          'Newtonsoft.Json/13.0.3': {},
          'Serilog/3.1.1': {},
          'NoSlash': {},
        },
        'empty-target': null,
      },
      libraries: {
        'MyApp/1.0.0': { type: 'project', serviceable: false, sha512: '' },
        'Newtonsoft.Json/13.0.3': { type: 'package', serviceable: true },
        '/1.0.0': { type: 'package' },
        'nover': { type: 'package' },
        'Null.Lib/1.0.0': null,
      },
    }));
    const r = await parser.parse('dotNet', p);
    expect(r.fileType).toBe('lockfile');
    expect(keys(r)).toEqual(['Newtonsoft.Json_:_13.0.3', 'Serilog_:_3.1.1']);
    expect(r.dependencies[0].purl).toBe('pkg:nuget/Newtonsoft.Json@13.0.3');
  });

  it('works with only a libraries section, and returns empty for invalid JSON', async () => {
    const libsOnly = await parser.parse('dotNet', write('deps-libs', 'A.deps.json', JSON.stringify({
      libraries: { 'Polly/8.4.2': { type: 'package' } },
    })));
    expect(keys(libsOnly)).toEqual(['Polly_:_8.4.2']);

    const bad = await parser.parse('dotNet', write('deps-bad', 'A.deps.json', '{'));
    expect(bad.dependencies).toEqual([]);
  });
});

describe('DotNetParser — dispatch', () => {
  it('returns an empty nuget result for unsupported file names', async () => {
    const r = await parser.parse('dotNet', write('other', 'Directory.Build.props', '<Project />'));
    expect(r.dependencies).toEqual([]);
    expect(r.packageManager).toBe('nuget');
  });

  it('matches file names case-insensitively', async () => {
    const r = await parser.parse('dotNet', write('upper', 'PACKAGES.CONFIG',
      '<packages><package id="Serilog" version="3.1.1" /></packages>'));
    expect(keys(r)).toEqual(['Serilog_:_3.1.1']);
  });
});
