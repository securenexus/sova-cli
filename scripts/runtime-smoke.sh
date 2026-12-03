#!/usr/bin/env bash
# Runtime smoke test for Node versions the test runner no longer supports.
#
# The published CLI supports Node >= 18, but vitest 5 needs Node >= 22.12. On
# older runtimes CI builds the CLI and exercises it end to end instead:
# version/help, a multi-ecosystem scan, signing and signature verification.
set -euo pipefail

cd "$(dirname "$0")/.."
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

echo "node $(node --version)"

node bin/sova.js --version | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'
node bin/sova.js --help | grep -q 'Usage: sova'
node bin/sova.js scan --help | grep -q -- '--signal-level'

# Unknown options must fail with exit 1.
if node bin/sova.js scan --definitely-not-an-option >/dev/null 2>&1; then
  echo "expected a usage error for an unknown option" >&2
  exit 1
fi

# Multi-ecosystem scan of the fixtures, unsigned.
node bin/sova.js scan --path tests/fixtures --output "$out/fixtures.json" --quiet --no-sign >/dev/null
node -e '
  const m = require(process.argv[1]);
  const langs = m.scan.languagesDetected;
  for (const want of ["javascript", "python", "java", "dotNet", "rust"]) {
    if (!langs.includes(want)) { console.error("missing language:", want, langs); process.exit(1); }
  }
  console.log("fixtures scan ok:", langs.length, "languages");
' "$out/fixtures.json"

# Signed self-scan, then verify the signature (exercises node:crypto Ed25519).
HOME="$out/home" node bin/sova.js scan --path . --output "$out/self.json" --quiet >/dev/null
HOME="$out/home" node bin/sova.js verify "$out/self.json"

echo "runtime smoke ok"
