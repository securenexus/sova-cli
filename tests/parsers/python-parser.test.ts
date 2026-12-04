import { describe, it, expect } from 'vitest';
import { PythonParser } from '../../src/parsers/python-parser.js';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const fixtureDir = resolve(__dirname, '../fixtures/python');
const parser = new PythonParser();

describe('PythonParser', () => {
  it('has correct supported languages', () => {
    expect(parser.supportedLanguages).toContain('python');
  });

  describe('requirements.txt', () => {
    const fixturePath = resolve(fixtureDir, 'requirements.txt');

    it('has fileType manifest and packageManager pip', async () => {
      const result = await parser.parse('python', fixturePath);
      expect(result.fileType).toBe('manifest');
      expect(result.packageManager).toBe('pip');
    });

    it('extracts dependencies', async () => {
      const result = await parser.parse('python', fixturePath);
      expect(result.dependencies.length).toBeGreaterThan(0);
    });

    it('parses exact version pins (==)', async () => {
      const result = await parser.parse('python', fixturePath);
      const keys = result.dependencies.map(d => d.key);
      expect(keys).toContain('flask_:_2.3.0');
      expect(keys).toContain('pandas_:_1.5.3');
    });

    it('parses minimum version constraints (>=)', async () => {
      const result = await parser.parse('python', fixturePath);
      const keys = result.dependencies.map(d => d.key);
      expect(keys).toContain('requests_:_2.28.0');
    });

    it('parses compatible release operator (~=)', async () => {
      const result = await parser.parse('python', fixturePath);
      const keys = result.dependencies.map(d => d.key);
      expect(keys).toContain('gunicorn_:_20.1.0');
    });

    it('includes packages without version specifier', async () => {
      const result = await parser.parse('python', fixturePath);
      const keys = result.dependencies.map(d => d.key);
      expect(keys).toContain('numpy_:_');
    });

    it('skips comment lines and -r directives', async () => {
      const result = await parser.parse('python', fixturePath);
      // comments and -r lines should not appear as deps
      const pkgNames = result.dependencies.map(d => d.name);
      expect(pkgNames).not.toContain('#');
      expect(pkgNames.some(n => n.startsWith('-'))).toBe(false);
      expect(pkgNames.some(n => n.startsWith('other-requirements'))).toBe(false);
    });

    it('returns empty additionalDependencies', async () => {
      const result = await parser.parse('python', fixturePath);
      expect(result.additionalDependencies).toEqual({});
    });
  });

  describe('nonexistent file', () => {
    it('returns empty dependencies for nonexistent requirements.txt', async () => {
      const result = await parser.parse('python', '/nonexistent/requirements.txt');
      expect(result.dependencies).toEqual([]);
    });

    it('returns empty result for unknown file type', async () => {
      const result = await parser.parse('python', '/nonexistent/unknown.file');
      expect(result.dependencies).toEqual([]);
      expect(result.packageManager).toBe('pip');
    });
  });
});

import { describe as describeV2, it as itV2, expect as expectV2 } from 'vitest';
import { writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { join as joinV2 } from 'node:path';
import { tmpdir as tmpdirV2 } from 'node:os';
import { PythonParser as PyV2 } from '../../src/parsers/python-parser.js';

const pyV2 = new PyV2();

describeV2('PythonParser v2 — scope tagging', () => {
  const tmp = mkdtempSync(joinV2(tmpdirV2(), 'sova-py-v2-'));

  itV2('requirements.txt → runtime scope', async () => {
    const p = joinV2(tmp, 'requirements.txt');
    writeFileSync(p, 'requests==2.31.0\nflask==2.0.0\n');
    const r = await pyV2.parse('python', p);
    expectV2(r.dependencies.length).toBeGreaterThanOrEqual(1);
    for (const a of r.dependencies) {
      expectV2(a.scope).toBe('runtime');
      expectV2(a.purl).toMatch(/^pkg:pypi\//);
    }
  });

  itV2('requirements-dev.txt → dev scope', async () => {
    const p = joinV2(tmp, 'requirements-dev.txt');
    writeFileSync(p, 'pytest==7.0.0\n');
    const r = await pyV2.parse('python', p);
    if (r.dependencies.length > 0) {
      expectV2(r.dependencies[0].scope).toBe('dev');
    }
  });

  itV2('Poetry pyproject.toml → runtime + dev scopes', async () => {
    const p = joinV2(tmp, 'pyproject.toml');
    writeFileSync(p, [
      '[tool.poetry]',
      'name = "x"',
      'version = "0.1.0"',
      '',
      '[tool.poetry.dependencies]',
      'python = "^3.10"',
      'django = "5.0.0"',
      '',
      '[tool.poetry.dev-dependencies]',
      'pytest = "7.0.0"',
      ''
    ].join('\n'));
    const r = await pyV2.parse('python', p);
    const django = r.dependencies.find(a => a.name === 'django');
    const pytest = r.dependencies.find(a => a.name === 'pytest');
    if (django) expectV2(django.scope).toBe('runtime');
    if (pytest) expectV2(pytest.scope).toBe('dev');
  });
});

// ── Per-format coverage (inputs written to a temp dir) ───────────────

const pyFmt = new PyV2();
const fmtRoot = mkdtempSync(joinV2(tmpdirV2(), 'sova-py-fmt-'));
let fmtCounter = 0;

/** Write `content` to a fresh temp dir under `name` and parse it. */
async function parseContent(name: string, content: string) {
  const dir = joinV2(fmtRoot, String(fmtCounter++));
  mkdirSync(dir, { recursive: true });
  const p = joinV2(dir, name);
  writeFileSync(p, content);
  return pyFmt.parse('python', p);
}

/** Compact [key, scope, rawScope] triples for exact assertions. */
function triples(r: { dependencies: Array<{ key: string; scope?: string; rawScope?: string }> }) {
  return r.dependencies.map(d => [d.key, d.scope, d.rawScope]);
}

describeV2('PythonParser — requirements.txt edge cases', () => {
  itV2('strips inline comments, extras and environment markers', async () => {
    const r = await parseContent('requirements.txt', [
      'requests[socks]==2.32.3  # pinned',
      'pywin32==308 ; sys_platform == "win32"',
      '--index-url https://example.invalid/simple',
      '',
      '   # indented comment',
      'packaging!=24.0',
      'idna<=3.10',
      'certifi>2024.1.1',
      'click<9',
    ].join('\n'));
    expectV2(triples(r)).toEqual([
      ['requests_:_2.32.3', 'runtime', 'requirements.txt'],
      ['pywin32_:_308', 'runtime', 'requirements.txt'],
      ['packaging_:_24.0', 'runtime', 'requirements.txt'],
      ['idna_:_3.10', 'runtime', 'requirements.txt'],
      ['certifi_:_2024.1.1', 'runtime', 'requirements.txt'],
      ['click_:_9', 'runtime', 'requirements.txt'],
    ]);
    expectV2(r.dependencies[0].purl).toBe('pkg:pypi/requests@2.32.3');
  });

  // Regression: multi-clause specifiers used to corrupt the name/version
  // ("foo<3,>=2" → name "foo<3"; ">=2.28,<3" → version "2.28,3").
  itV2('keeps only the first clause of a multi-clause specifier', async () => {
    const r = await parseContent('requirements.txt', 'requests>=2.28,<3\nurllib3<3,>=2\nidna>=3.7,!=3.8\n');
    expectV2(r.dependencies.map(d => d.key)).toEqual(['requests_:_2.28', 'urllib3_:_3', 'idna_:_3.7']);
  });

  itV2.each([
    ['dev-requirements.txt', 'dev', 'requirements-dev.txt'],
    ['requirements_test.txt', 'dev', 'requirements-dev.txt'],
    ['test-requirements.txt', 'dev', 'requirements-dev.txt'],
    ['requirements-prod.txt', 'runtime', 'requirements.txt'],
    ['base-requirements.txt', 'runtime', 'requirements.txt'],
  ])('%s → %s scope', async (name, scope, rawScope) => {
    const r = await parseContent(name, 'pytest==8.3.4\n');
    expectV2(triples(r)).toEqual([['pytest_:_8.3.4', scope, rawScope]]);
    expectV2(r.fileType).toBe('manifest');
  });

  itV2('empty requirements.txt yields no dependencies', async () => {
    const r = await parseContent('requirements.txt', '');
    expectV2(r.dependencies).toEqual([]);
    expectV2(r.packageManager).toBe('pip');
  });
});

describeV2('PythonParser — Pipfile', () => {
  itV2('maps [packages] → runtime and [dev-packages] → dev', async () => {
    const r = await parseContent('Pipfile', [
      '[[source]]',
      'url = "https://pypi.org/simple"',
      'name = "pypi"',
      '',
      '[packages]',
      'requests = "==2.32.3"',
      'flask = {version = ">=3.1.0", extras = ["async"]}',
      'mylib = {git = "https://example.invalid/mylib.git", tag = "v1.4.0"}',
      'otherlib = {git = "https://example.invalid/other.git", branch = "main"}',
      'localpkg = {path = "./localpkg"}',
      'click = "*"',
      '',
      '[dev-packages]',
      'pytest = "~=8.3"',
      '',
      '[requires]',
      'python_version = "3.12"',
    ].join('\n'));
    expectV2(r.fileType).toBe('manifest');
    expectV2(r.packageManager).toBe('pip');
    expectV2(triples(r)).toEqual([
      ['requests_:_2.32.3', 'runtime', 'packages'],
      ['flask_:_3.1.0', 'runtime', 'packages'],
      ['mylib_:_v1.4.0', 'runtime', 'packages'],
      ['otherlib_:_main', 'runtime', 'packages'],
      ['localpkg_:_', 'runtime', 'packages'],
      // "*" is normalised by the shared base parser to "0"
      ['click_:_0', 'runtime', 'packages'],
      ['pytest_:_8.3', 'dev', 'dev-packages'],
    ]);
  });

  itV2('is detected case-insensitively in a nested path', async () => {
    const r = await parseContent('pipfile', '[packages]\nidna = "==3.10"\n');
    expectV2(r.dependencies.map(d => d.key)).toEqual(['idna_:_3.10']);
  });

  itV2('returns empty for malformed TOML', async () => {
    const r = await parseContent('Pipfile', '[packages\nrequests = ');
    expectV2(r.dependencies).toEqual([]);
    expectV2(r.fileType).toBe('manifest');
  });

  itV2('returns empty for an empty file or one with no package sections', async () => {
    expectV2((await parseContent('Pipfile', '')).dependencies).toEqual([]);
    expectV2((await parseContent('Pipfile', '[requires]\npython_version = "3.12"\n')).dependencies).toEqual([]);
  });

  itV2('ignores a non-table section value', async () => {
    const r = await parseContent('Pipfile', 'packages = "oops"\n[dev-packages]\npytest = "==8.3.4"\n');
    expectV2(triples(r)).toEqual([['pytest_:_8.3.4', 'dev', 'dev-packages']]);
  });
});

describeV2('PythonParser — Pipfile.lock', () => {
  itV2('maps default → runtime and develop → dev with normalised versions', async () => {
    const lock = {
      _meta: { hash: { sha256: 'abc' }, 'pipfile-spec': 6 },
      default: {
        requests: { hashes: ['sha256:00'], version: '==2.32.3' },
        certifi: { version: '==2024.12.14', markers: "python_version >= '3.6'" },
        mylib: { git: 'https://example.invalid/mylib.git', ref: 'abcdef1234567' },
      },
      develop: {
        pytest: { version: '==8.3.4' },
      },
    };
    const r = await parseContent('Pipfile.lock', JSON.stringify(lock));
    expectV2(r.fileType).toBe('lockfile');
    expectV2(r.packageManager).toBe('pip');
    expectV2(triples(r)).toEqual([
      ['requests_:_2.32.3', 'runtime', 'default'],
      ['certifi_:_2024.12.14', 'runtime', 'default'],
      ['mylib_:_', 'runtime', 'default'],
      ['pytest_:_8.3.4', 'dev', 'develop'],
    ]);
    expectV2(r.dependencies[0].version).toBe('2.32.3');
  });

  itV2('handles a lock with only one section and an empty version', async () => {
    const r = await parseContent('Pipfile.lock', JSON.stringify({ develop: { ruff: { version: '' } }, default: 'bad' }));
    expectV2(triples(r)).toEqual([['ruff_:_', 'dev', 'develop']]);
  });

  itV2('returns empty for invalid JSON and empty file', async () => {
    const bad = await parseContent('Pipfile.lock', '{ not json');
    expectV2(bad.dependencies).toEqual([]);
    expectV2(bad.fileType).toBe('lockfile');
    expectV2((await parseContent('Pipfile.lock', '')).dependencies).toEqual([]);
  });
});

describeV2('PythonParser — poetry.lock', () => {
  const lock = [
    '[[package]]',
    'name = "requests"',
    'version = "2.32.3"',
    'category = "main"',
    '',
    '[package.dependencies]',
    'certifi = ">=2017.4.17"',
    'idna = ">=2.5,<4"',
    'charset-normalizer = ">=2,<4"',
    '',
    '[[package]]',
    'name = "certifi"',
    'version = "2024.12.14"',
    '',
    '[[package]]',
    'name = "IDNA"',
    'version = "3.10"',
    '',
    '[[package]]',
    'name = "pytest"',
    'version = "8.3.4"',
    'category = "dev"',
    '',
    '[package.dependencies]',
    'pluggy = ">=1.5,<2"',
    '',
    '[[package]]',
    'name = "noversion"',
    '',
  ].join('\n');

  itV2('extracts packages with category-based scope', async () => {
    const r = await parseContent('poetry.lock', lock);
    expectV2(r.fileType).toBe('lockfile');
    expectV2(r.packageManager).toBe('poetry');
    expectV2(triples(r)).toEqual([
      ['requests_:_2.32.3', 'runtime', 'poetry-lock-main'],
      ['certifi_:_2024.12.14', 'runtime', 'poetry-lock-main'],
      ['IDNA_:_3.10', 'runtime', 'poetry-lock-main'],
      ['pytest_:_8.3.4', 'dev', 'poetry-lock-dev'],
    ]);
  });

  itV2('builds the dependency tree from resolved versions only', async () => {
    const r = await parseContent('poetry.lock', lock);
    // charset-normalizer and pluggy are not in the lock → dropped;
    // pytest therefore has no resolvable children and is omitted.
    expectV2(r.additionalDependencies).toEqual({
      'requests_:_2.32.3': ['certifi_:_2024.12.14', 'idna_:_3.10'],
    });
  });

  itV2('returns empty for malformed TOML, no packages, or empty file', async () => {
    for (const content of ['[[package]\nname=', 'content-hash = "x"\n', '']) {
      const r = await parseContent('poetry.lock', content);
      expectV2(r.dependencies).toEqual([]);
      expectV2(r.additionalDependencies).toEqual({});
      expectV2(r.fileType).toBe('lockfile');
    }
  });
});

describeV2('PythonParser — pyproject.toml', () => {
  itV2('PEP 621: dependencies → runtime, optional-dependencies → optional', async () => {
    const r = await parseContent('pyproject.toml', [
      '[project]',
      'name = "demo"',
      'version = "0.1.0"',
      'dependencies = [',
      '  "requests[socks]>=2.32.3",',
      '  "pywin32>=308; sys_platform == \'win32\'",',
      '  "click",',
      '  "rich ~= 13.9",',
      '  "",',
      '  "!!invalid",',
      ']',
      '',
      '[project.optional-dependencies]',
      'test = ["pytest>=8.3.4", "coverage[toml]==7.6.10"]',
      'docs = ["mkdocs>=1.6.1"]',
    ].join('\n'));
    expectV2(r.packageManager).toBe('pip');
    expectV2(r.fileType).toBe('manifest');
    expectV2(triples(r)).toEqual([
      ['requests_:_2.32.3', 'runtime', 'dependencies'],
      ['pywin32_:_308', 'runtime', 'dependencies'],
      ['click_:_', 'runtime', 'dependencies'],
      ['rich_:_13.9', 'runtime', 'dependencies'],
      ['pytest_:_8.3.4', 'optional', 'optional-dependencies-test'],
      ['coverage_:_7.6.10', 'optional', 'optional-dependencies-test'],
      ['mkdocs_:_1.6.1', 'optional', 'optional-dependencies-docs'],
    ]);
  });

  itV2('PEP 621: tolerates a non-array optional group and missing dependencies', async () => {
    const r = await parseContent('pyproject.toml', [
      '[project]',
      'name = "demo"',
      '',
      '[project.optional-dependencies]',
      'weird = "pytest"',
      'ok = ["ruff==0.8.4"]',
    ].join('\n'));
    expectV2(triples(r)).toEqual([['ruff_:_0.8.4', 'optional', 'optional-dependencies-ok']]);
  });

  itV2('Poetry: dependencies, dev-dependencies and groups; python is skipped', async () => {
    const r = await parseContent('pyproject.toml', [
      '[tool.poetry]',
      'name = "demo"',
      'version = "0.1.0"',
      '',
      '[tool.poetry.dependencies]',
      'python = "^3.10"',
      'django = "^5.1.4"',
      'requests = {version = "^2.32.3", extras = ["socks"]}',
      'mylib = {git = "https://example.invalid/mylib.git", tag = "v2.0.0"}',
      'other = {git = "https://example.invalid/other.git", branch = "develop"}',
      'localpkg = {path = "../localpkg"}',
      '',
      '[tool.poetry.dev-dependencies]',
      'black = "24.10.0"',
      '',
      '[tool.poetry.group.test.dependencies]',
      'pytest = "^8.3.4"',
      '',
      '[tool.poetry.group.docs]',
      'optional = true',
    ].join('\n'));
    expectV2(r.packageManager).toBe('poetry');
    expectV2(triples(r)).toEqual([
      ['django_:_5.1.4', 'runtime', 'dependencies'],
      ['requests_:_2.32.3', 'runtime', 'dependencies'],
      ['mylib_:_v2.0.0', 'runtime', 'dependencies'],
      ['other_:_develop', 'runtime', 'dependencies'],
      ['localpkg_:_', 'runtime', 'dependencies'],
      ['black_:_24.10.0', 'dev', 'dev-dependencies'],
      ['pytest_:_8.3.4', 'dev', 'poetry-group-test'],
    ]);
  });

  itV2('dedupes identical keys, keeping the first (runtime) occurrence', async () => {
    const r = await parseContent('pyproject.toml', [
      '[project]',
      'name = "demo"',
      'dependencies = ["requests==2.32.3"]',
      '',
      '[tool.poetry.dependencies]',
      'requests = "2.32.3"',
      '',
      '[tool.poetry.group.dev.dependencies]',
      'requests = "2.32.3"',
    ].join('\n'));
    expectV2(triples(r)).toEqual([['requests_:_2.32.3', 'runtime', 'dependencies']]);
    // Poetry section seen after [project] wins the package manager
    expectV2(r.packageManager).toBe('poetry');
  });

  itV2('Flit: tool.flit.metadata.requires → runtime', async () => {
    const r = await parseContent('pyproject.toml', [
      '[tool.flit.metadata]',
      'module = "demo"',
      'requires = ["requests>=2.32.3", "click"]',
    ].join('\n'));
    expectV2(r.packageManager).toBe('pip');
    expectV2(triples(r)).toEqual([
      ['requests_:_2.32.3', 'runtime', 'flit-requires'],
      ['click_:_', 'runtime', 'flit-requires'],
    ]);
  });

  itV2('Flit without metadata and unrelated tool tables yield nothing', async () => {
    const r = await parseContent('pyproject.toml', '[tool.flit.sdist]\ninclude = ["x"]\n\n[tool.ruff]\nline-length = 100\n');
    expectV2(r.dependencies).toEqual([]);
    expectV2(r.packageManager).toBe('pip');
  });

  itV2('build-system only / empty / malformed → no deps, poetry default PM', async () => {
    for (const content of ['[build-system]\nrequires = ["hatchling"]\n', '', '[project\nname=']) {
      const r = await parseContent('pyproject.toml', content);
      expectV2(r.dependencies).toEqual([]);
      expectV2(r.packageManager).toBe('poetry');
    }
  });
});

describeV2('PythonParser — setup.cfg', () => {
  // Regression: non-indented option keys (python_requires, zip_safe) and
  // extras names (dev, test) used to be reported as packages, and an inline
  // extras value ("test = coverage") was dropped.
  itV2('parses install_requires, setup_requires and extras_require', async () => {
    const r = await parseContent('setup.cfg', [
      '[metadata]',
      'name = demo',
      'version = 0.1.0',
      '',
      '[options]',
      'packages = find:',
      'install_requires =',
      '    requests>=2.32.3',
      '    # a comment inside the list',
      '    click',
      '    pywin32>=308; sys_platform == "win32"',
      '',
      'python_requires = >=3.9',
      'zip_safe = False',
      'setup_requires =',
      '\tsetuptools-scm>=8.1',
      '',
      '[options.extras_require]',
      'dev =',
      '    pytest>=8.3.4',
      '    ruff',
      'test = coverage[toml]>=7.6',
      '',
      '[options.entry_points]',
      'console_scripts =',
      '    demo = demo.cli:main',
    ].join('\n'));
    expectV2(triples(r)).toEqual([
      ['requests_:_2.32.3', 'runtime', 'install_requires'],
      ['click_:_', 'runtime', 'install_requires'],
      ['pywin32_:_308', 'runtime', 'install_requires'],
      ['setuptools-scm_:_8.1', 'build', 'setup_requires'],
      ['pytest_:_8.3.4', 'optional', 'extras_require'],
      ['ruff_:_', 'optional', 'extras_require'],
      ['coverage_:_7.6', 'optional', 'extras_require'],
    ]);
    const names = r.dependencies.map(d => d.name);
    for (const leaked of ['python_requires', 'zip_safe', 'dev', 'test', 'demo', 'console_scripts']) {
      expectV2(names).not.toContain(leaked);
    }
  });

  itV2('parses inline single-value install_requires= and setup_requires=', async () => {
    const r = await parseContent('setup.cfg', [
      '[options]',
      'install_requires=requests>=2.32.3',
      'setup_requires = wheel',
    ].join('\n'));
    expectV2(triples(r)).toEqual([
      ['requests_:_2.32.3', 'runtime', 'install_requires'],
      ['wheel_:_', 'build', 'setup_requires'],
    ]);
  });

  itV2('a new section ends the install_requires list', async () => {
    const r = await parseContent('setup.cfg', [
      '[options]',
      'install_requires =',
      '    requests==2.32.3',
      '[flake8]',
      '    max-line-length',
    ].join('\n'));
    expectV2(r.dependencies.map(d => d.key)).toEqual(['requests_:_2.32.3']);
  });

  itV2('empty setup.cfg yields no dependencies', async () => {
    expectV2((await parseContent('setup.cfg', '')).dependencies).toEqual([]);
  });
});

describeV2('PythonParser — setup.py', () => {
  itV2('parses install_requires, tests_require and setup_requires', async () => {
    const r = await parseContent('setup.py', [
      'from setuptools import setup',
      'setup(',
      '    name="demo",',
      '    install_requires=[',
      '        "requests>=2.32.3",',
      "        'click',",
      '        "rich==13.9.4",',
      '    ],',
      '    tests_require=["pytest>=8.3.4"],',
      '    setup_requires = ["setuptools-scm>=8.1"],',
      ')',
    ].join('\n'));
    expectV2(r.fileType).toBe('manifest');
    expectV2(triples(r)).toEqual([
      ['requests_:_2.32.3', 'runtime', 'install_requires'],
      ['click_:_', 'runtime', 'install_requires'],
      ['rich_:_13.9.4', 'runtime', 'install_requires'],
      ['pytest_:_8.3.4', 'dev', 'tests_require'],
      ['setuptools-scm_:_8.1', 'build', 'setup_requires'],
    ]);
  });

  // Regression: spaces around the operator and dotted names used to drop the
  // entry; an extras bracket ended the list early (dropping everything after);
  // multi-clause specifiers produced versions like "2.31,3".
  itV2('handles whitespace, dotted names, extras, multi-clause specs and markers', async () => {
    const r = await parseContent('setup.py', [
      'setup(',
      '    install_requires=[',
      '        "requests >= 2.32.3",',
      '        "zope.interface>=7.2",',
      '        "urllib3[socks]>=2.3.0",',
      '        "idna>=3.7,<4",',
      "        \"pywin32>=308; sys_platform == 'win32'\",",
      '        "click",',
      '    ],',
      ')',
    ].join('\n'));
    expectV2(r.dependencies.map(d => d.key)).toEqual([
      'requests_:_2.32.3',
      'zope.interface_:_7.2',
      'urllib3_:_2.3.0',
      'idna_:_3.7',
      'pywin32_:_308',
      'click_:_',
    ]);
  });

  itV2('no recognised lists (e.g. variable reference) → no deps', async () => {
    const r = await parseContent('setup.py', 'REQS = open("r.txt").read()\nsetup(install_requires=REQS)\n');
    expectV2(r.dependencies).toEqual([]);
    expectV2((await parseContent('setup.py', '')).dependencies).toEqual([]);
  });
});

describeV2('PythonParser — uv.lock', () => {
  const lock = [
    'version = 1',
    '',
    '[[package]]',
    'name = "demo"',
    'version = "0.1.0"',
    'source = { editable = "." }',
    'dependencies = [',
    '  { name = "requests" },',
    '  { name = "Click" },',
    '  { name = "missing" },',
    '  {},',
    ']',
    '',
    '[[package]]',
    'name = "tool"',
    'version = "1.0.0"',
    'dependencies = ["certifi", "absent"]',
    '',
    '[[package]]',
    'name = "requests"',
    'version = "2.32.3"',
    'dependencies = [{ name = "notlocked" }]',
    '',
    '[[package]]',
    'name = "click"',
    'version = "8.1.8"',
    '',
    '[[package]]',
    'name = "certifi"',
    'version = "2024.12.14"',
    '',
    '[[package]]',
    'name = "noversion"',
  ].join('\n');

  itV2('extracts versioned packages as runtime', async () => {
    const r = await parseContent('uv.lock', lock);
    expectV2(r.fileType).toBe('lockfile');
    expectV2(r.packageManager).toBe('uv');
    expectV2(triples(r)).toEqual([
      ['demo_:_0.1.0', 'runtime', 'uv-lock'],
      ['tool_:_1.0.0', 'runtime', 'uv-lock'],
      ['requests_:_2.32.3', 'runtime', 'uv-lock'],
      ['click_:_8.1.8', 'runtime', 'uv-lock'],
      ['certifi_:_2024.12.14', 'runtime', 'uv-lock'],
    ]);
  });

  itV2('builds the tree from object and string entries, skipping unresolved', async () => {
    const r = await parseContent('uv.lock', lock);
    expectV2(r.additionalDependencies).toEqual({
      'demo_:_0.1.0': ['requests_:_2.32.3', 'Click_:_8.1.8'],
      'tool_:_1.0.0': ['certifi_:_2024.12.14'],
    });
  });

  itV2('ignores non-string, non-table dependency entries', async () => {
    const r = await parseContent('uv.lock', '[[package]]\nname = "odd"\nversion = "1.0.0"\ndependencies = [1, 2]\n');
    expectV2(r.dependencies.map(d => d.key)).toEqual(['odd_:_1.0.0']);
    expectV2(r.additionalDependencies).toEqual({});
  });

  itV2('returns empty for malformed TOML, no packages, or empty file', async () => {
    for (const content of ['[[package\n', 'version = 1\n', '']) {
      const r = await parseContent('uv.lock', content);
      expectV2(r.dependencies).toEqual([]);
      expectV2(r.additionalDependencies).toEqual({});
    }
  });
});

describeV2('PythonParser — conda environment.yml', () => {
  itV2('parses conda specs and the pip subsection', async () => {
    const r = await parseContent('environment.yml', [
      'name: demo',
      'channels:',
      '  - conda-forge',
      'dependencies:',
      '  - python=3.12',
      '  - numpy==2.2.1',
      '  - scipy>=1.14.1',
      '  - pandas<=2.2.3',
      '  - matplotlib!=3.9.0',
      '  - pyarrow>18.0',
      '  - pillow<12',
      '  - pip',
      '  - conda-forge::xarray=2024.11.0',
      '  - scikit-learn=1.6.0=py312h_0',
      '  - 42',
      '  - pip:',
      '      - requests[socks]>=2.32.3',
      '      - rich==13.9.4 ; python_version >= "3.8"',
      '      - 7',
      '  - other: [x]',
    ].join('\n'));
    expectV2(r.fileType).toBe('manifest');
    expectV2(r.packageManager).toBe('conda');
    expectV2(triples(r)).toEqual([
      ['python_:_3.12', 'runtime', 'conda-dependencies'],
      ['numpy_:_2.2.1', 'runtime', 'conda-dependencies'],
      ['scipy_:_1.14.1', 'runtime', 'conda-dependencies'],
      ['pandas_:_2.2.3', 'runtime', 'conda-dependencies'],
      ['matplotlib_:_3.9.0', 'runtime', 'conda-dependencies'],
      ['pyarrow_:_18.0', 'runtime', 'conda-dependencies'],
      ['pillow_:_12', 'runtime', 'conda-dependencies'],
      ['pip_:_', 'runtime', 'conda-dependencies'],
      // Regression: the "channel::" prefix used to be kept in the package name
      ['xarray_:_2024.11.0', 'runtime', 'conda-dependencies'],
      ['scikit-learn_:_1.6.0', 'runtime', 'conda-dependencies'],
      ['requests_:_2.32.3', 'runtime', 'conda-pip'],
      ['rich_:_13.9.4', 'runtime', 'conda-pip'],
    ]);
  });

  itV2('is selected for any .yaml/.yml name', async () => {
    const r = await parseContent('conda.yaml', 'dependencies:\n  - numpy=2.2.1\n');
    expectV2(r.dependencies.map(d => d.key)).toEqual(['numpy_:_2.2.1']);
  });

  itV2.each([
    ['empty file', ''],
    ['comment only (null document)', '# nothing\n'],
    ['malformed YAML', 'dependencies: [unclosed\n  - x: : :'],
    ['scalar document', 'just a string\n'],
    ['no dependencies key', 'name: demo\n'],
    ['dependencies not a list', 'dependencies:\n  numpy: 1\n'],
  ])('returns empty for %s', async (_label, content) => {
    const r = await parseContent('environment.yml', content);
    expectV2(r.dependencies).toEqual([]);
    expectV2(r.packageManager).toBe('conda');
  });
});
