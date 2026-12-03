import { describe, it, expect } from 'vitest';
import { JavaSignals } from '../../../src/security/signals/java-signals.js';

const detector = new JavaSignals();
const SRC = '/project/src/main/java/App.java';

describe('JavaSignals', () => {
  it('language property is "java"', () => {
    expect(detector.language).toBe('java');
  });

  // Existing manifest detection still works
  it('detects exec-maven-plugin in pom.xml', () => {
    const signals = detector.detect('/project/pom.xml', '<plugin><artifactId>exec-maven-plugin</artifactId></plugin>');
    expect(signals.some(s => s.type === 'exec-maven-plugin')).toBe(true);
  });

  it('detects gradle-exec-task in build.gradle', () => {
    const signals = detector.detect('/project/build.gradle', 'task myTask(type: Exec) { commandLine "ls" }');
    expect(signals.some(s => s.type === 'gradle-exec-task')).toBe(true);
  });

  // Source pattern: unsafe-deserialization
  describe('unsafe-deserialization', () => {
    it('detects ObjectInputStream usage', () => {
      const signals = detector.detect(SRC, 'ObjectInputStream ois = new ObjectInputStream(fis);');
      expect(signals.some(s => s.type === 'java-deserialization')).toBe(true);
      expect(signals.find(s => s.type === 'java-deserialization')!.severity).toBe('critical');
      expect(signals.find(s => s.type === 'java-deserialization')!.category).toBe('unsafe-deserialization');
    });

    it('detects readObject() call', () => {
      const signals = detector.detect(SRC, 'Object obj = ois.readObject();');
      expect(signals.some(s => s.type === 'java-deserialization')).toBe(true);
    });
  });

  // Source pattern: code-injection
  describe('code-injection', () => {
    it('detects Runtime.getRuntime().exec()', () => {
      const signals = detector.detect(SRC, 'Runtime.getRuntime().exec(userInput)');
      expect(signals.some(s => s.type === 'runtime-exec')).toBe(true);
      expect(signals.find(s => s.type === 'runtime-exec')!.severity).toBe('high');
      expect(signals.find(s => s.type === 'runtime-exec')!.category).toBe('code-injection');
    });
  });

  it('returns no source signals for clean Java code', () => {
    const clean = `
public class App {
    public static void main(String[] args) {
        System.out.println("Hello, World!");
    }
}
`;
    const signals = detector.detect(SRC, clean);
    expect(signals).toHaveLength(0);
  });

  it('scans source patterns on non-build-file Java files', () => {
    const signals = detector.detect('/project/src/Util.java', 'new ObjectInputStream(stream)');
    expect(signals.some(s => s.type === 'java-deserialization')).toBe(true);
  });

  describe('non-central-repo', () => {
    const pom = (url: string) =>
      `<project><repositories><repository><id>r</id><url>${url}</url></repository></repositories></project>`;
    const flagged = (url: string) =>
      detector.detect('/project/pom.xml', pom(url)).some(s => s.type === 'non-central-repo');

    it('does not flag Maven Central hosts', () => {
      expect(flagged('https://repo.maven.apache.org/maven2')).toBe(false);
      expect(flagged('https://repo1.maven.org/maven2/')).toBe(false);
      expect(flagged('http://central.maven.org/maven2')).toBe(false);
      expect(flagged('  https://REPO.MAVEN.APACHE.ORG/maven2  ')).toBe(false);
    });

    it('flags third-party repositories', () => {
      expect(flagged('https://jitpack.io')).toBe(true);
    });

    it('flags hosts that only contain a central hostname as a substring', () => {
      expect(flagged('https://evil.example/repo.maven.apache.org/maven2')).toBe(true);
      expect(flagged('https://repo.maven.apache.org.evil.example/maven2')).toBe(true);
      expect(flagged('https://evilrepo1.maven.org/maven2')).toBe(true);
      expect(flagged('https://user@evil.example?repo1.maven.org')).toBe(true);
    });

    it('flags unparseable URLs such as unresolved properties', () => {
      expect(flagged('${repo.url}')).toBe(true);
    });

    it('flags every non-central repository', () => {
      const xml = `<repositories>
        <repository><url>https://a.example</url></repository>
        <repository><url>https://repo1.maven.org/maven2</url></repository>
        <repository><url>https://b.example</url></repository>
      </repositories>`;
      const hits = detector.detect('/project/pom.xml', xml).filter(s => s.type === 'non-central-repo');
      expect(hits.map(h => h.description)).toEqual([
        'POM declares non-central repository: https://a.example',
        'POM declares non-central repository: https://b.example',
      ]);
    });

    it('does not take a <url> from outside the repository element', () => {
      const xml = '<repository><id>x</id></repository><scm><url>https://a.example</url></scm>';
      expect(detector.detect('/project/pom.xml', xml).some(s => s.type === 'non-central-repo')).toBe(false);
    });
  });
});
