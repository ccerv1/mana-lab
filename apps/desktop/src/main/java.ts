import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

export interface JavaLookupDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  exists: (p: string) => boolean;
  /** Runs a command and returns stdout, or throws. */
  run: (cmd: string, args: string[]) => string;
}

const defaultDeps: JavaLookupDeps = {
  platform: process.platform,
  env: process.env,
  exists: existsSync,
  run: (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'] }),
};

/**
 * Finds the Java executable for the engine.
 *
 * Order: an explicit setting, the runtime bundled with the app (Phase 6), JAVA_HOME, macOS
 * `java_home`, Homebrew's OpenJDK, then plain `java` on PATH. Apps opened from the macOS Finder do
 * not inherit the shell's PATH, so `java` alone often fails there even when a JDK is installed.
 */
export function resolveJava(configured: string, deps: JavaLookupDeps = defaultDeps, bundled: string | null = null): string {
  if (configured && configured !== 'java') return configured;
  if (bundled && deps.exists(bundled)) return bundled;
  // Paths follow the platform being resolved for (the host's in the app; any in tests).
  const p = deps.platform === 'win32' ? path.win32 : path.posix;
  const exe = deps.platform === 'win32' ? 'java.exe' : 'java';
  const javaHome = deps.env.JAVA_HOME;
  if (javaHome && deps.exists(p.join(javaHome, 'bin', exe))) return p.join(javaHome, 'bin', exe);
  if (deps.platform === 'darwin') {
    try {
      const home = deps.run('/usr/libexec/java_home', ['-v', '17+']).trim();
      if (home && deps.exists(p.join(home, 'bin', 'java'))) return p.join(home, 'bin', 'java');
    } catch {
      // no registered JDK; try Homebrew next
    }
    for (const prefix of ['/opt/homebrew/opt', '/usr/local/opt']) {
      for (const formula of ['openjdk', 'openjdk@21', 'openjdk@17']) {
        const candidate = p.join(prefix, formula, 'bin', 'java');
        if (deps.exists(candidate)) return candidate;
      }
    }
  }
  return 'java';
}
