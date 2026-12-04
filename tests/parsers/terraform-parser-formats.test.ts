import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TerraformParser } from '../../src/parsers/terraform-parser.js';

const parser = new TerraformParser();
const tmp = mkdtempSync(join(tmpdir(), 'sova-tf-fmt-'));

/** Write `file` with `body` into a fresh subdirectory and return its path. */
function write(dir: string, file: string, body: string): string {
  const d = join(tmp, dir);
  mkdirSync(d, { recursive: true });
  const p = join(d, file);
  writeFileSync(p, body);
  return p;
}

const keys = (r: { dependencies: { key: string }[] }) => r.dependencies.map(d => d.key);

describe('TerraformParser — modules', () => {
  it('extracts registry modules with versions; skips local paths and git sources', async () => {
    const p = write('modules', 'main.tf', [
      'terraform {',
      '  required_providers {',
      '    aws = {',
      '      source  = "hashicorp/aws"',
      '      version = "~> 5.80"',
      '    }',
      '  }',
      '}',
      '',
      'module "vpc" {',
      '  source  = "terraform-aws-modules/vpc/aws"',
      '  version = "~> 5.16.0"',
      '  name    = "main"',
      '}',
      '',
      'module "vpc_again" {',
      '  source  = "Terraform-AWS-Modules/vpc/aws"',
      '  version = "5.16.0"',
      '}',
      '',
      'module "unpinned" {',
      '  source = "cloudposse/label/null"',
      '}',
      '',
      'module "local_rel" {',
      '  source = "./modules/network"',
      '}',
      '',
      'module "local_abs" {',
      '  source = "/opt/modules/db"',
      '}',
      '',
      'module "from_git" {',
      '  source = "git::https://example.com/infra/modules.git//vpc?ref=v1.2.0"',
      '}',
      '',
      'module "no_source" {',
      '  count = 0',
      '}',
    ].join('\n'));
    const r = await parser.parse('terraform', p);
    expect(r.fileType).toBe('manifest');
    expect(keys(r)).toEqual([
      'hashicorp/aws_:_5.80',
      'terraform-aws-modules/vpc/aws_:_5.16.0',
      'cloudposse/label/null_:_',
    ]);
    expect(r.dependencies.every(d => d.scope === 'runtime')).toBe(true);
  });
});

describe('TerraformParser — required_providers', () => {
  it('parses providers whose attributes are not in source-then-version order', async () => {
    // Only the lenient pass understands these entries
    const p = write('rp-reordered', 'versions.tf', [
      'terraform {',
      '  required_providers {',
      '    google = {',
      '      version = ">= 6.0, < 7.0"',
      '      source  = "hashicorp/google"',
      '    }',
      '    null = {',
      '      source = "hashicorp/null"',
      '    }',
      '    broken = {',
      '      version = "1.0.0"',
      '    }',
      '  }',
      '}',
    ].join('\n'));
    const r = await parser.parse('terraform', p);
    expect(keys(r)).toEqual(['hashicorp/google_:_6.0', 'hashicorp/null_:_']);
  });

  it('keeps every provider when ordered and reordered entries are mixed', async () => {
    const p = write('rp-mixed', 'versions.tf', [
      'terraform {',
      '  required_providers {',
      '    aws = {',
      '      source  = "hashicorp/aws"',
      '      version = "5.80.0"',
      '    }',
      '    google = {',
      '      version = "6.12.0"',
      '      source  = "hashicorp/google"',
      '    }',
      '    random = {',
      '      source = "hashicorp/random"',
      '    }',
      '  }',
      '}',
    ].join('\n'));
    const r = await parser.parse('terraform', p);
    expect(keys(r)).toEqual([
      'hashicorp/aws_:_5.80.0',
      'hashicorp/google_:_6.12.0',
      'hashicorp/random_:_',
    ]);
  });

  it('dedupes providers by case-insensitive source', async () => {
    const p = write('rp-dup', 'versions.tf', [
      'terraform {',
      '  required_providers {',
      '    aws = { source = "hashicorp/aws", version = "5.80.0" }',
      '    aws2 = { source = "HashiCorp/AWS", version = "5.79.0" }',
      '  }',
      '}',
    ].join('\n'));
    const r = await parser.parse('terraform', p);
    expect(keys(r)).toEqual(['hashicorp/aws_:_5.80.0']);
  });

  it('extracts a version from constraint strings', async () => {
    const cases: Array<[string, string]> = [
      ['~> 5.0', '5.0'],
      ['>= 1.2.3, < 2.0.0', '1.2.3'],
      ['!= 3.1.0', '3.1.0'],
      ['= 4.0.0', '4.0.0'],
      ['latest', ''],
    ];
    for (const [i, [constraint, expected]] of cases.entries()) {
      const r = await parser.parse('terraform', write(`rp-constraint-${i}`, 'main.tf',
        `terraform {\n  required_providers {\n    p = {\n      source  = "example/p"\n      version = "${constraint}"\n    }\n  }\n}\n`));
      expect(r.dependencies.map(d => d.version)).toEqual([expected]);
    }
  });

  it('returns nothing for unbalanced or brace-less required_providers blocks', async () => {
    for (const [dir, body] of [
      ['rp-unbalanced', 'terraform {\n  required_providers {\n    aws = {\n      version = "1.0"\n      source = "hashicorp/aws"\n'],
      ['rp-nobrace', '# required_providers are declared elsewhere\n'],
      ['rp-none', 'resource "null_resource" "x" {}\n'],
    ]) {
      const r = await parser.parse('terraform', write(dir, 'main.tf', body));
      expect(r.dependencies).toEqual([]);
    }
  });

  it('returns an empty result for an empty .tf file', async () => {
    const r = await parser.parse('terraform', write('empty', 'main.tf', ''));
    expect(r.dependencies).toEqual([]);
    expect(r.packageManager).toBe('terraform');
  });
});

describe('TerraformParser — .terraform.lock.hcl', () => {
  it('reads provider versions and ignores constraints and hashes', async () => {
    const p = write('lock', '.terraform.lock.hcl', [
      '# This file is maintained automatically by "terraform init".',
      '# Manual edits may be lost in future updates.',
      '',
      'provider "registry.terraform.io/hashicorp/aws" {',
      '  version     = "5.80.0"',
      '  constraints = "~> 5.80"',
      '  hashes = [',
      '    "h1:q3Ih0jBrYqZ9N2dA6bUoH3XHn3SVcHRJMW39BBtu2kQ=",',
      '    "zh:0d5b9c5ad8e18bcb5d4bd1a5c7a8e0d1e0f6e2c8f5c6a7b8c9d0e1f2a3b4c5d6",',
      '  ]',
      '}',
      '',
      'provider "registry.terraform.io/hashicorp/random" {',
      '  constraints = "3.6.3"',
      '}',
    ].join('\n'));
    const r = await parser.parse('terraform', p);
    expect(r.fileType).toBe('lockfile');
    expect(keys(r)).toEqual([
      'registry.terraform.io/hashicorp/aws_:_5.80.0',
      'registry.terraform.io/hashicorp/random_:_',
    ]);
  });

  it('returns empty for an empty lock file and for unsupported file names', async () => {
    const empty = await parser.parse('terraform', write('lock-empty', '.terraform.lock.hcl', ''));
    expect(empty.dependencies).toEqual([]);
    expect(empty.fileType).toBe('lockfile');
    const other = await parser.parse('terraform', write('other', 'terraform.tfvars', 'region = "x"'));
    expect(other.dependencies).toEqual([]);
    expect(other.packageManager).toBe('terraform');
  });
});
