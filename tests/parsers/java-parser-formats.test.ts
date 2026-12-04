import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JavaParser } from '../../src/parsers/java-parser.js';

const parser = new JavaParser();
const tmp = mkdtempSync(join(tmpdir(), 'sova-java-fmt-'));

/** Write `file` with `body` into a fresh subdirectory and return its path. */
function write(dir: string, file: string, body: string): string {
  const d = join(tmp, dir);
  mkdirSync(d, { recursive: true });
  const p = join(d, file);
  writeFileSync(p, body);
  return p;
}

const keys = (r: { dependencies: { key: string }[] }) => r.dependencies.map(d => d.key);

describe('JavaParser — pom.xml', () => {
  it('reads dependencies, dependencyManagement, build plugins and the parent POM', async () => {
    const p = write('pom-full', 'pom.xml', [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<project xmlns="http://maven.apache.org/POM/4.0.0">',
      '  <modelVersion>4.0.0</modelVersion>',
      '  <parent>',
      '    <groupId>org.springframework.boot</groupId>',
      '    <artifactId>spring-boot-starter-parent</artifactId>',
      '    <version>3.3.5</version>',
      '  </parent>',
      '  <groupId>com.example</groupId>',
      '  <artifactId>demo</artifactId>',
      '  <version>2.0</version>',
      '  <properties>',
      '    <jackson.version>2.18.1</jackson.version>',
      '    <compiler.plugin.version>3.13.0</compiler.plugin.version>',
      '  </properties>',
      '  <dependencies>',
      '    <dependency>',
      '      <groupId>com.fasterxml.jackson.core</groupId>',
      '      <artifactId>jackson-databind</artifactId>',
      '      <version>${jackson.version}</version>',
      '    </dependency>',
      '    <dependency>',
      '      <groupId>org.junit.jupiter</groupId>',
      '      <artifactId>junit-jupiter</artifactId>',
      '      <version>5.11.3</version>',
      '      <scope>test</scope>',
      '    </dependency>',
      '    <dependency>',
      '      <groupId>jakarta.servlet</groupId>',
      '      <artifactId>jakarta.servlet-api</artifactId>',
      '      <version>6.1.0</version>',
      '      <scope>PROVIDED</scope>',
      '    </dependency>',
      '    <dependency>',
      '      <groupId>${project.groupId}</groupId>',
      '      <artifactId>demo-core</artifactId>',
      '      <version>${project.version}</version>',
      '    </dependency>',
      '    <dependency>',
      '      <groupId>com.example</groupId>',
      '      <artifactId>uses-unknown-prop</artifactId>',
      '      <version>${not.defined}</version>',
      '    </dependency>',
      '    <dependency>',
      '      <groupId>org.example</groupId>',
      '      <artifactId>custom-scope</artifactId>',
      '      <version>1.0.0</version>',
      '      <scope>weird</scope>',
      '    </dependency>',
      '    <dependency>',
      '      <groupId>no.artifact</groupId>',
      '      <version>1.0.0</version>',
      '    </dependency>',
      '  </dependencies>',
      '  <dependencyManagement>',
      '    <dependencies>',
      '      <dependency>',
      '        <groupId>org.springframework.cloud</groupId>',
      '        <artifactId>spring-cloud-dependencies</artifactId>',
      '        <version>2023.0.3</version>',
      '        <type>pom</type>',
      '        <scope>import</scope>',
      '      </dependency>',
      '    </dependencies>',
      '  </dependencyManagement>',
      '  <build>',
      '    <plugins>',
      '      <plugin>',
      '        <groupId>org.apache.maven.plugins</groupId>',
      '        <artifactId>maven-compiler-plugin</artifactId>',
      '        <version>${compiler.plugin.version}</version>',
      '      </plugin>',
      '      <plugin>',
      '        <artifactId>maven-surefire-plugin</artifactId>',
      '        <version>3.5.2</version>',
      '      </plugin>',
      '      <plugin>',
      '        <groupId>org.example</groupId>',
      '      </plugin>',
      '    </plugins>',
      '  </build>',
      '</project>',
    ].join('\n'));
    const r = await parser.parse('java', p);
    expect(r.projectName).toBe('demo');
    // Versions are strings — "2.0" must not be coerced to 2
    expect(r.projectVersion).toBe('2.0');
    expect(keys(r)).toEqual([
      'com.fasterxml.jackson.core:jackson-databind_:_2.18.1',
      'org.junit.jupiter:junit-jupiter_:_5.11.3',
      'jakarta.servlet:jakarta.servlet-api_:_6.1.0',
      'com.example:demo-core_:_2.0',
      'com.example:uses-unknown-prop_:_',
      'org.example:custom-scope_:_1.0.0',
      'org.springframework.cloud:spring-cloud-dependencies_:_2023.0.3',
      'org.apache.maven.plugins:maven-compiler-plugin_:_3.13.0',
      'maven-surefire-plugin_:_3.5.2',
      'org.springframework.boot:spring-boot-starter-parent_:_3.3.5',
    ]);

    const byName = Object.fromEntries(r.dependencies.map(d => [d.name, d]));
    expect(byName['com.fasterxml.jackson.core:jackson-databind']).toMatchObject({ scope: 'runtime', rawScope: 'compile' });
    expect(byName['org.junit.jupiter:junit-jupiter']).toMatchObject({ scope: 'dev', rawScope: 'test' });
    expect(byName['jakarta.servlet:jakarta.servlet-api']).toMatchObject({ scope: 'runtime', rawScope: 'provided' });
    // Scopes not in the map fall back to runtime and keep the lowercased raw value
    expect(byName['org.example:custom-scope']).toMatchObject({ scope: 'runtime', rawScope: 'weird' });
    expect(byName['org.springframework.cloud:spring-cloud-dependencies']).toMatchObject({ scope: 'runtime', rawScope: 'import' });
    expect(byName['org.springframework.boot:spring-boot-starter-parent'].purl)
      .toBe('pkg:maven/org.springframework.boot/spring-boot-starter-parent@3.3.5');
  });

  it('handles a single plugin, a parent without groupId, and no dependencies section', async () => {
    const p = write('pom-minimal', 'pom.xml', [
      '<project>',
      '  <parent><artifactId>parent-only</artifactId><version>1.0.0</version></parent>',
      '  <artifactId>child</artifactId>',
      '  <build><plugins><plugin>',
      '    <groupId>org.apache.maven.plugins</groupId>',
      '    <artifactId>maven-jar-plugin</artifactId>',
      '    <version>3.4.2</version>',
      '  </plugin></plugins></build>',
      '</project>',
    ].join('\n'));
    const r = await parser.parse('java', p);
    expect(r.projectName).toBe('child');
    expect(r.projectVersion).toBe('');
    expect(keys(r)).toEqual([
      'org.apache.maven.plugins:maven-jar-plugin_:_3.4.2',
      'parent-only_:_1.0.0',
    ]);
  });

  it('ignores empty sections and a parent without artifactId', async () => {
    const p = write('pom-empty-sections', 'pom.xml', [
      '<project>',
      '  <artifactId>x</artifactId>',
      '  <parent><groupId>org.example</groupId></parent>',
      '  <dependencies><notADependency>1</notADependency></dependencies>',
      '  <dependencyManagement><other>1</other></dependencyManagement>',
      '  <build><plugins><other>1</other></plugins></build>',
      '</project>',
    ].join('\n'));
    const r = await parser.parse('java', p);
    expect(r.dependencies).toEqual([]);
  });

  it('returns empty for malformed XML or a missing <project> root', async () => {
    for (const [dir, body] of [
      ['pom-bad', '<project><dependencies>'],
      ['pom-noroot', '<settings><artifactId>x</artifactId></settings>'],
      ['pom-blank', ''],
    ]) {
      const r = await parser.parse('java', write(dir, 'pom.xml', body));
      expect(r.dependencies).toEqual([]);
      expect(r.packageManager).toBe('maven');
    }
  });
});

describe('JavaParser — build.gradle variants', () => {
  it('reads string notation, map notation and plugin versions (Groovy DSL)', async () => {
    const p = write('gradle-groovy', 'build.gradle', [
      'plugins {',
      "    id 'java'",
      "    id 'org.springframework.boot' version '3.3.5'",
      '}',
      'dependencies {',
      "    implementation 'com.google.guava:guava:33.3.1-jre'",
      "    implementation 'com.google.guava:guava:33.3.1-jre'",
      '    api "org.slf4j:slf4j-api:2.0.16"',
      "    compileOnly 'org.projectlombok:lombok:1.18.34'",
      "    annotationProcessor 'org.projectlombok:lombok:1.18.34'",
      "    testImplementation group: 'org.junit.jupiter', name: 'junit-jupiter', version: '5.11.3'",
      "    implementation group: 'commons-io', name: 'commons-io', version: '2.17.0'",
      "    implementation project(':core')",
      "    implementation 'no-version:artifact'",
      '}',
    ].join('\n'));
    const r = await parser.parse('java', p);
    expect(r.packageManager).toBe('gradle');
    expect(keys(r)).toEqual([
      'com.google.guava:guava_:_33.3.1-jre',
      'org.slf4j:slf4j-api_:_2.0.16',
      'org.projectlombok:lombok_:_1.18.34',
      'org.junit.jupiter:junit-jupiter_:_5.11.3',
      'commons-io:commons-io_:_2.17.0',
      'org.springframework.boot_:_3.3.5',
    ]);
    const byName = Object.fromEntries(r.dependencies.map(d => [d.name, d]));
    expect(byName['org.junit.jupiter:junit-jupiter'].scope).toBe('dev');
    expect(byName['commons-io:commons-io'].scope).toBe('runtime');
    // A plugin id is not a Maven coordinate, so no PURL is emitted for it
    expect(byName['org.springframework.boot'].purl).toBeUndefined();
  });

  it('reads parenthesised string notation and plugin ids (Kotlin DSL)', async () => {
    const p = write('gradle-kts', 'build.gradle.kts', [
      'plugins {',
      '    id("org.jetbrains.kotlin.jvm") version "2.0.21"',
      '}',
      'dependencies {',
      '    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.9.0")',
      '    runtimeOnly("org.postgresql:postgresql:42.7.4")',
      '    testImplementation("io.mockk:mockk:1.13.13")',
      '}',
    ].join('\n'));
    const r = await parser.parse('kotlin', p);
    expect(r.fileType).toBe('manifest');
    expect(keys(r)).toEqual([
      'org.jetbrains.kotlinx:kotlinx-coroutines-core_:_1.9.0',
      'org.postgresql:postgresql_:_42.7.4',
      'io.mockk:mockk_:_1.13.13',
      'org.jetbrains.kotlin.jvm_:_2.0.21',
    ]);
    expect(r.dependencies.map(d => d.scope)).toEqual(['runtime', 'runtime', 'dev', 'runtime']);
  });

  it('tags test-only configurations as dev', async () => {
    const p = write('gradle-test-configs', 'build.gradle', [
      'dependencies {',
      "    testCompile 'junit:junit:4.13.2'",
      "    testRuntimeOnly 'org.junit.platform:junit-platform-launcher:1.11.3'",
      "    testCompileOnly 'org.projectlombok:lombok:1.18.34'",
      "    classpath 'com.android.tools.build:gradle:8.7.2'",
      '}',
    ].join('\n'));
    const r = await parser.parse('java', p);
    const scopeOf = Object.fromEntries(r.dependencies.map(d => [d.name, d.scope]));
    expect(scopeOf).toEqual({
      'junit:junit': 'dev',
      'org.junit.platform:junit-platform-launcher': 'dev',
      'org.projectlombok:lombok': 'dev',
      'com.android.tools.build:gradle': 'runtime',
    });
  });

  it('dedupes a plugin also declared as a dependency and returns empty for an empty file', async () => {
    const dup = await parser.parse('java', write('gradle-dup', 'build.gradle', [
      "id 'a.b' version '1.0.0'",
      "id 'a.b' version '1.0.0'",
      "implementation group: 'g', name: 'n', version: '1.0.0'",
      "implementation group: 'g', name: 'n', version: '1.0.0'",
    ].join('\n')));
    expect(keys(dup)).toEqual(['g:n_:_1.0.0', 'a.b_:_1.0.0']);

    const empty = await parser.parse('java', write('gradle-empty', 'build.gradle', ''));
    expect(empty.dependencies).toEqual([]);
    expect(empty.packageManager).toBe('gradle');
  });
});

describe('JavaParser — gradle.lockfile', () => {
  it('reads group:artifact:version entries, skipping comments, empty= and malformed lines', async () => {
    const p = write('lockfile', 'gradle.lockfile', [
      '# This is a Gradle generated file for dependency locking.',
      '# Manual edits can break the build and are not advised.',
      '# This file is expected to be part of source control.',
      'com.google.guava:failureaccess:1.0.2=compileClasspath,runtimeClasspath',
      'com.google.guava:guava:33.3.1-jre=compileClasspath,runtimeClasspath',
      'org.slf4j:slf4j-api:2.0.16',
      'not-a-gav=compileClasspath',
      '',
      '   ',
      'empty=annotationProcessor,testAnnotationProcessor',
    ].join('\r\n'));
    const r = await parser.parse('java', p);
    expect(r.fileType).toBe('lockfile');
    expect(r.packageManager).toBe('gradle');
    expect(keys(r)).toEqual([
      'com.google.guava:failureaccess_:_1.0.2',
      'com.google.guava:guava_:_33.3.1-jre',
      'org.slf4j:slf4j-api_:_2.0.16',
    ]);
    expect(r.dependencies[1]).toMatchObject({ scope: 'runtime', purl: 'pkg:maven/com.google.guava/guava@33.3.1-jre' });
  });

  it('returns empty for an empty or missing lockfile', async () => {
    const empty = await parser.parse('java', write('lockfile-empty', 'gradle.lockfile', ''));
    expect(empty.dependencies).toEqual([]);
    expect(empty.fileType).toBe('lockfile');
    const missing = await parser.parse('java', join(tmp, 'nope', 'gradle.lockfile'));
    expect(missing.dependencies).toEqual([]);
  });
});
