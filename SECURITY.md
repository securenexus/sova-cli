# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| 1.x     | Yes       |
| < 1.0   | No        |

## Reporting a Vulnerability

**Do not open a public issue for security vulnerabilities.**

Report privately through GitHub:
[**Report a vulnerability**](https://github.com/securenexus/sova-cli/security/advisories/new)
(Security tab → Advisories → Report a vulnerability). This keeps the report,
discussion and fix in one private advisory and lets us credit you and request a
CVE.

If you cannot use GitHub, email security@securenexus.ai instead. Either way, include:

1. Description of the vulnerability
2. Steps to reproduce
3. Impact assessment
4. Suggested fix (if any)

We will acknowledge receipt within 48 hours and provide a timeline
for a fix within 5 business days.

## Scope

SOVA parses dependency files from user-provided directories. Security
concerns include but are not limited to:

- Path traversal beyond the scan directory
- Unsafe parsing of XML, YAML, TOML, or JSON files
- Regular expression denial of service (ReDoS)
- Sensitive data leakage in generated manifests
- Supply chain vulnerabilities in SOVA's own dependencies

## Verifying releases

Releases are published from GitHub Actions with npm provenance. To check that
an installed version was built from this repository:

```bash
npm audit signatures
```

and see the "Provenance" section on the package page at
https://www.npmjs.com/package/@securenexus/sova.

Each [GitHub Release](https://github.com/securenexus/sova-cli/releases) also
carries the exact package tarball, its SHA-256 checksum and a Sigstore
build-provenance bundle (`*.sigstore.json`). To verify a downloaded tarball:

```bash
gh attestation verify securenexus-sova-<version>.tgz --repo securenexus/sova-cli
```

The npm package is published from that same tarball.
