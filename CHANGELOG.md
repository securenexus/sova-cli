# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## 1.3.0 — 2026-12-10

### Fixed

- Direct and transitive dependencies are told apart reliably. A project could scan as
  all-direct (974 direct, 0 transitive for one that declares 27).
- One lockfile per JavaScript project folder. When a folder holds several (a leftover
  `pnpm-lock.yaml` beside a current `package-lock.json`), the scanner keeps the one
  `package.json`'s `packageManager` names, else the one whose top-level dependencies best
  match `package.json`, newest on a tie, and warns about the rest. Previously all were
  merged, mixing a stale dependency tree into the manifest.
- `pnpm-lock.yaml` now records parent → child edges: `importers` for the project's own
  dependencies, `snapshots` (v9) or `packages` (v6–v8) for each package's. Scoped keys with
  a peer suffix are split at the right `@`, and the project's `devDependencies` are
  dev-scoped.
- `yarn.lock` now records parent → child edges, each dependency spec resolved to the entry
  that satisfies it.
- `go.mod` requirements marked `// indirect` carry `rawScope: "indirect"` instead of being
  reported like direct ones.

### Changed

- The post-scan message and README point at https://allclear.securenexus.io.

## 1.2.0 — 2026-12-03

### Security

- Signal detectors no longer hang on crafted or simply large files. The GitHub Actions
  detector backtracked exponentially on long `run: |` blocks (an ordinary workflow could
  stall a scan indefinitely); the Docker, Dart and version-normalisation paths had
  quadratic regexes. All are now linear and guarded by a ReDoS regression sweep
  (CodeQL `js/redos`, `js/polynomial-redos`).
- Maven repositories are matched against Maven Central by exact hostname. A URL such as
  `https://evil.example/repo.maven.apache.org/` previously passed as Central and hid the
  `non-central-repo` dependency-confusion signal
  (CodeQL `js/incomplete-url-substring-sanitization`).
- Parser registry lookups ignore inherited properties, so a language named `constructor`
  or `toString` can no longer resolve to a bogus parser.

### Fixed

- XML manifests (`pom.xml`, `*.csproj`, `packages.config`, `*.nuspec`) keep versions exactly as
  written. The previous XML library coerced numeric-looking values, so `<version>2.0</version>`
  was reported as `2` and `1.10` as `1.1`. Entities such as `&amp;` and numeric character
  references are now decoded.
- Docker image references are split correctly in both `Dockerfile` and compose files.
  Digest-pinned images (`python@sha256:…`) were reported as a package named `python@sha256`,
  `node:18@sha256:…` kept the digest in its version, and a `FROM` with a registry port
  (`registry:5000/app:v1`) was reported as image `registry`. The tag is now the version, and the
  digest is used only when there is no tag.
- Python manifests:
  - `requirements.txt` and `setup.py` specifiers with several clauses (`requests>=2.28,<3`) now keep
    the first clause as the version instead of a corrupted value such as `2.28,3` (or a corrupted
    name for `foo<3,>=2`).
  - `setup.cfg` no longer reports options such as `python_requires` or `zip_safe`, or extra names,
    as packages, and an inline value in `[options.extras_require]` (`test = coverage`) is kept.
  - `setup.py` lists containing an extras bracket (`"urllib3[socks]>=2.0"`) are no longer cut
    short, and entries with dotted names or spaces around the operator are no longer dropped.
  - conda channel prefixes (`conda-forge::xarray`) are removed from the package name.
- .NET manifests:
  - `.deps.json` no longer reports the application itself as a NuGet dependency.
  - Multi-targeted `packages.lock.json` dependency trees link each package to the version resolved
    for the same target framework, not whichever framework was listed last.
  - `.nuspec` license expressions (`<license type="expression">MIT</license>`) are reported as
    `MIT` instead of `[object Object]`.
- Terraform: providers written with `version` before `source`, or without a version, are no longer
  dropped when another provider in the same block uses the usual order.
- Gradle: `testRuntimeOnly` and `testCompileOnly` dependencies are tagged `dev`, not `runtime`.
- Packages, build properties and Docker ARGs named after built-in object properties
  (`constructor`, `toString`, `hasOwnProperty`, `__proto__`) are treated as ordinary names in every
  parser. Previously lockfile dependency trees (Cargo, Composer, npm, Julia, Poetry, uv, NuGet,
  Bundler) could resolve them to junk versions such as `function Object() { [native code] }`, and
  `$(constructor)` / `${constructor}` property references and ARGs did the same.

### Detection improvements

- `piped-remote-exec` now covers YAML folded blocks (`run: >`), shell `\` continuations
  in workflows and Dockerfiles, lowercase `run` instructions and `| sudo bash`; it no
  longer flags `curl … | sha256sum` or commented-out `# RUN` lines.
- Docker signals now run on `*.dockerfile` and `compose.yml` / `compose.yaml`, matching
  file discovery.
- A `<url>` outside a `<repository>` block (for example in `<scm>`) is no longer reported
  as a repository.
- Dart `git:` / `path:` signals no longer fire on unindented keys that follow blank lines.

### Changed

- After a scan the CLI points to the allClear app at https://app.securenexus.io
  (SOVA → New scan) to upload the manifest.
- Dropped the `commander` dependency in favour of a small built-in argument parser
  (`commander` 13+ is ESM-only and cannot load in this CommonJS package). Help text,
  error messages and exit codes are unchanged.
- `sova scan <path>` is accepted as shorthand for `sova scan --path <path>`. Previously the
  positional was silently ignored and the current directory was scanned instead. Passing
  both forms is an error.
- `--max-depth` must be a non-negative integer and `--signal-level` one of
  `critical|high|medium|low|info`; invalid values now fail fast instead of being ignored.
- Replaced `fast-xml-parser` with a small built-in XML reader: DTDs are never processed (no XXE
  or entity expansion), output objects have no prototype, and parsing is a single linear pass
  with depth and size limits. Removes two runtime packages and clears its open advisories.

### Infrastructure

- Property-based fuzz tests (fast-check, dev-only) for the XML reader, argument parser, security
  signal detectors and the requirements.txt, go.mod and Gemfile.lock parsers.
- Runtime dependencies cut from four packages (plus one transitive) to two: `@iarna/toml` and
  `yaml`. `npm audit` reports no vulnerabilities.
- Releases are built once in GitHub Actions and the same tarball is published to npm (with
  provenance) and attached to the GitHub Release with a SHA-256 checksum and a Sigstore
  build-provenance bundle. CI runs the full suite on
  Node 22/24 and an end-to-end runtime smoke test on Node 18/20.

## 1.1.0 — 2026-05-11

### Breaking changes — manifest schema v2.0

`SovaManifest.applications` shape changed from `Record<string, string[]>` to `Record<string, Application[]>`.
`Application` is `{ name, version, scope, rawScope?, purl?, key }`.

New top-level field `engines: Record<string, RuntimeConstraint[]>` carries runtime constraints
(e.g. Node `engines.node`, Python `python_requires`, PHP platform requirements,
R `Depends:R`) — previously misclassified as dependencies.

New top-level field `manifestSchema: "2.0"` identifies the schema version.

The SecureNexus backend rejects v1 manifests. There is no transitional v1+v2 acceptance
window — this is a hard cutover, so the SOVA CLI ≥ 1.1.0 and the SecureNexus backend v2
must be used together.

### Fixes

- `engines.node` no longer emitted as a phantom npm package.
- Each dependency carries explicit `scope` ∈ `{runtime, dev, peer, optional, build}`.
- `--no-include-dev` now actually filters dev dependencies (was a silent no-op).
- New flags: `--include-peer` / `--no-include-peer`, `--include-optional` / `--no-include-optional`.
- All 27 parsers emit Application objects with scope tags + PURLs (where ecosystem supports PURL).

### Migration

For backend integrators: branch on `manifest.manifestSchema`. Absent or any value other than `"2.0"` → reject.

For CLI consumers parsing `applications` JSON directly: each entry is now an object `{name, version, scope, rawScope?, purl?, key}` — not a `name_:_version` string. Use `entry.key` to recover the legacy string format if needed.

## 1.0.0

### Added
- Initial open-source release
- 27 language parsers for dependency extraction
- Security signal detection across all supported languages
- Interactive and non-interactive CLI modes
- JSON manifest output compatible with SecureNexus platform
- Apache-2.0 license

### Security
- Safe XML parsing (XXE protection)
- Symlink traversal protection in file discovery
- ReDoS-safe regex patterns in signal detectors
- Path traversal prevention in signal detector file reads
