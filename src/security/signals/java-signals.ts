/**
 * Java/Kotlin/Groovy security signal detection (pom.xml, build.gradle, build.gradle.kts).
 */

import type { SecuritySignal, ISignalDetector } from '../types.js';
import { createSignal } from '../types.js';

/** Maven Central hostnames, matched exactly (never by substring — CodeQL js/incomplete-url-substring-sanitization). */
const MAVEN_CENTRAL_HOSTS = new Set(['repo.maven.apache.org', 'repo1.maven.org', 'central.maven.org']);

/** True only when `url` parses and its hostname is a Maven Central host. Unparseable (e.g. `${prop}`) counts as non-central. */
function isMavenCentral(url: string): boolean {
  try {
    return MAVEN_CENTRAL_HOSTS.has(new URL(url.trim()).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * `<repository>` blocks and their `<url>`, found with indexOf rather than a lazy
 * `[\s\S]*?` regex, which went quadratic on unclosed or repeated tags.
 */
function* pomRepositories(content: string): Generator<{ url: string; block: string }> {
  const OPEN = '<repository>', CLOSE = '</repository>', URL_OPEN = '<url>', URL_CLOSE = '</url>';
  let from = 0;
  for (;;) {
    const start = content.indexOf(OPEN, from);
    if (start === -1) return;
    const end = content.indexOf(CLOSE, start + OPEN.length);
    if (end === -1) return;
    from = end + CLOSE.length;
    const block = content.slice(start, from);
    const u = block.indexOf(URL_OPEN);
    if (u === -1) continue;
    const ue = block.indexOf(URL_CLOSE, u + URL_OPEN.length);
    if (ue === -1) continue;
    const url = block.slice(u + URL_OPEN.length, ue);
    if (url.trim()) yield { url: url.trim(), block };
  }
}
import { detectObfuscationInScript } from './base-signals.js';

export class JavaSignals implements ISignalDetector {
  language = 'java';

  detect(filePath: string, content: string): SecuritySignal[] {
    const base = filePath.split('/').pop() ?? '';
    const signals: SecuritySignal[] = [];

    if (base === 'pom.xml') signals.push(...this.detectPom(filePath, content));
    else if (base === 'build.gradle' || base === 'build.gradle.kts') signals.push(...this.detectGradle(filePath, content));

    signals.push(...this.detectSourcePatterns(filePath, content));
    return signals;
  }

  private detectPom(file: string, content: string): SecuritySignal[] {
    const signals: SecuritySignal[] = [];

    // Critical: exec-maven-plugin
    if (content.includes('exec-maven-plugin')) {
      signals.push(createSignal(file, this.language, 'install-script', 'exec-maven-plugin',
        'POM uses exec-maven-plugin -- can execute arbitrary commands during build',
        'critical'));
    }

    // Critical: maven-antrun-plugin
    if (content.includes('maven-antrun-plugin')) {
      signals.push(createSignal(file, this.language, 'install-script', 'antrun-plugin',
        'POM uses maven-antrun-plugin -- executes Ant tasks with shell access',
        'critical'));
    }

    // High: non-central repository
    for (const repo of pomRepositories(content)) {
      if (!isMavenCentral(repo.url)) {
        signals.push(createSignal(file, this.language, 'dependency-confusion', 'non-central-repo',
          `POM declares non-central repository: ${repo.url}`,
          'high', repo.block.substring(0, 200)));
      }
    }

    return signals;
  }

  private detectGradle(file: string, content: string): SecuritySignal[] {
    const signals: SecuritySignal[] = [];

    // Critical: Exec task type
    if (/type\s*[:=]\s*Exec\b/.test(content) || /Exec::class/.test(content)) {
      signals.push(createSignal(file, this.language, 'install-script', 'gradle-exec-task',
        'Gradle build defines Exec task -- runs arbitrary system commands',
        'critical'));
    }

    // High: buildscript block (can inject plugins from arbitrary repos)
    if (/buildscript\s*\{/.test(content)) {
      signals.push(createSignal(file, this.language, 'install-script', 'gradle-buildscript',
        'Gradle uses buildscript block -- can load plugins from arbitrary sources',
        'high'));
    }

    // High: doLast / doFirst (task action injection)
    if (/\bdoLast\s*\{/.test(content) || /\bdoFirst\s*\{/.test(content)) {
      signals.push(createSignal(file, this.language, 'install-script', 'gradle-task-action',
        'Gradle build uses doLast/doFirst -- injects code into task execution',
        'high'));
    }

    // High: custom repositories
    const hasCustomRepo = /repositories\s*\{/.test(content)
      && (/maven\s*\{/.test(content) || /url\s*[=(]/.test(content))
      && !(/mavenCentral\(\)/.test(content) && !/maven\s*\{/.test(content));
    if (hasCustomRepo) {
      signals.push(createSignal(file, this.language, 'dependency-confusion', 'gradle-custom-repo',
        'Gradle declares custom Maven repositories beyond mavenCentral',
        'high'));
    }

    // General obfuscation
    signals.push(...detectObfuscationInScript(file, this.language, content));

    return signals;
  }

  private detectSourcePatterns(file: string, content: string): SecuritySignal[] {
    const signals: SecuritySignal[] = [];

    // unsafe-deserialization
    if (/\bObjectInputStream\b/.test(content) || /\breadObject\s*\(/.test(content)) {
      signals.push(createSignal(file, this.language, 'unsafe-deserialization', 'java-deserialization',
        'Java ObjectInputStream — unsafe deserialization risk', 'critical'));
    }

    // code-injection
    if (/Runtime\.getRuntime\(\)\.exec\s*\(/.test(content)) {
      signals.push(createSignal(file, this.language, 'code-injection', 'runtime-exec',
        'Runtime.exec() — command injection risk', 'high'));
    }

    return signals;
  }
}
