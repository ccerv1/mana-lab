import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export interface EnginePaths {
  bridgeJar: string;
  forgeAssetsDir: string;
  forgeDesktopJar: string;
  forgePin: ForgePin;
}

export interface ForgePin {
  repository: string;
  tag: string;
  commit: string;
  version: string;
}

/** Resolves engine artifacts inside a development checkout of the repository. */
export function resolveDevEnginePaths(repoRoot: string): EnginePaths {
  const pin = JSON.parse(readFileSync(path.join(repoRoot, 'engine', 'forge.pin.json'), 'utf8')) as ForgePin;
  return {
    bridgeJar: path.join(repoRoot, 'engine', 'bridge', 'target', 'mana-lab-bridge.jar'),
    forgeAssetsDir: path.join(repoRoot, 'engine', 'forge', 'forge-gui') + path.sep,
    forgeDesktopJar: path.join(
      repoRoot,
      'engine',
      'forge',
      'forge-gui-desktop',
      'target',
      `forge-gui-desktop-${pin.version}-jar-with-dependencies.jar`,
    ),
    forgePin: pin,
  };
}

export function missingArtifacts(paths: EnginePaths): string[] {
  return [paths.bridgeJar, path.join(paths.forgeAssetsDir, 'res')].filter((p) => !existsSync(p));
}
