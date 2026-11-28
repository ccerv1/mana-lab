import { describe, expect, it } from 'vitest';
import { resolveJava, type JavaLookupDeps } from '../src/main/java.js';

const deps = (over: Partial<JavaLookupDeps> & { files?: string[] }): JavaLookupDeps => ({
  platform: 'darwin',
  env: {},
  exists: (p) => (over.files ?? []).includes(p),
  run: () => {
    throw new Error('no java_home');
  },
  ...over,
});

describe('resolveJava', () => {
  it('keeps an explicit setting', () => {
    expect(resolveJava('/custom/java', deps({}))).toBe('/custom/java');
  });

  it('prefers JAVA_HOME', () => {
    expect(resolveJava('java', deps({ env: { JAVA_HOME: '/jdk' }, files: ['/jdk/bin/java'] }))).toBe('/jdk/bin/java');
  });

  it('builds Windows paths for Windows, whatever the host', () => {
    const d = deps({ platform: 'win32', env: { JAVA_HOME: 'C:\\Program Files\\Java\\jdk-21' }, files: ['C:\\Program Files\\Java\\jdk-21\\bin\\java.exe'] });
    expect(resolveJava('java', d)).toBe('C:\\Program Files\\Java\\jdk-21\\bin\\java.exe');
    expect(resolveJava('java', deps({ platform: 'win32', env: { JAVA_HOME: 'C:\\jdk' } }))).toBe('java');
  });

  it('asks macOS java_home for a 17+ JDK', () => {
    const d = deps({ run: () => '/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home\n', files: ['/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home/bin/java'] });
    expect(resolveJava('java', d)).toBe('/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home/bin/java');
  });

  it('falls back to Homebrew OpenJDK on macOS, then to PATH', () => {
    expect(resolveJava('java', deps({ files: ['/opt/homebrew/opt/openjdk/bin/java'] }))).toBe('/opt/homebrew/opt/openjdk/bin/java');
    expect(resolveJava('java', deps({}))).toBe('java');
    expect(resolveJava('java', deps({ platform: 'linux', files: ['/opt/homebrew/opt/openjdk/bin/java'] }))).toBe('java');
  });

  it('prefers the bundled runtime over everything but an explicit setting', () => {
    const bundled = '/Applications/Mana Lab.app/Contents/Resources/engine/jre/bin/java';
    const d = deps({ env: { JAVA_HOME: '/jdk' }, files: ['/jdk/bin/java', bundled] });
    expect(resolveJava('java', d, bundled)).toBe(bundled);
    expect(resolveJava('/custom/java', d, bundled)).toBe('/custom/java');
    // A missing bundled runtime (development, or a build staged with --no-jre) falls through.
    expect(resolveJava('java', deps({ env: { JAVA_HOME: '/jdk' }, files: ['/jdk/bin/java'] }), bundled)).toBe('/jdk/bin/java');
  });
});
