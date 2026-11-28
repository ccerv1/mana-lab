import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { resolveDevEnginePaths, type EnginePaths, type ForgePin } from '@mana-lab/engine-client';

export interface AppPaths {
  dataDir: string;
  databaseFile: string;
  forgeHomeRoot: string;
  logDir: string;
  decksDir: string;
  engine: EnginePaths;
  /** The Java runtime shipped with a packaged app (build/engine/jre), or null in development. */
  bundledJava: string | null;
}

/**
 * Packaged builds carry the engine under resources/engine; development uses the repository
 * checkout (apps/desktop -> repo root). MANA_LAB_ENGINE_ROOT overrides the repository root.
 */
export function resolveAppPaths(): AppPaths {
  const dataDir = app.getPath('userData');
  let engine: EnginePaths;
  let decksDir: string;
  let bundledJava: string | null = null;
  const javaIn = (base: string) => path.join(base, 'jre', 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  if (app.isPackaged && !process.env.MANA_LAB_ENGINE_ROOT) {
    const base = path.join(process.resourcesPath, 'engine');
    const pin = JSON.parse(readFileSync(path.join(base, 'forge.pin.json'), 'utf8')) as ForgePin;
    engine = {
      bridgeJar: path.join(base, 'mana-lab-bridge.jar'),
      forgeAssetsDir: path.join(base, 'forge-gui') + path.sep,
      forgeDesktopJar: '',
      forgePin: pin,
    };
    decksDir = path.join(process.resourcesPath, 'decks');
    bundledJava = javaIn(base);
  } else {
    const repo = process.env.MANA_LAB_ENGINE_ROOT ?? path.resolve(app.getAppPath(), '..', '..');
    engine = resolveDevEnginePaths(repo);
    decksDir = path.join(repo, 'resources', 'decks');
  }
  return {
    dataDir,
    databaseFile: path.join(dataDir, 'database', 'mana-lab.sqlite'),
    forgeHomeRoot: path.join(dataDir, 'forge-home'),
    logDir: path.join(dataDir, 'logs'),
    decksDir,
    engine,
    bundledJava,
  };
}

export function bundledDeckFiles(decksDir: string): string[] {
  if (!existsSync(decksDir)) return [];
  return readdirSync(decksDir)
    .filter((f) => f.endsWith('.dck'))
    .sort()
    .map((f) => path.join(decksDir, f));
}
