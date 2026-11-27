/**
 * Builds the pinned Forge engine and the Mana Lab bridge.
 *
 *   pnpm engine:build            build what is missing
 *   pnpm engine:build --force    rebuild Forge even if it is already installed in ~/.m2
 *   pnpm engine:build --skip-cli skip forge-gui-desktop (only needed for the upstream `sim` cross-check)
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { capture, mavenRepoHas, readPin, repoRoot, run } from './lib.js';

const args = new Set(process.argv.slice(2));
const pin = readPin();
const forgeDir = path.join(repoRoot, 'engine', 'forge');

if (!existsSync(path.join(forgeDir, 'pom.xml'))) {
  throw new Error('engine/forge is empty. Run `pnpm bootstrap` (git submodule update --init) first.');
}
const head = capture('git', ['-C', forgeDir, 'rev-parse', 'HEAD']).trim();
if (head !== pin.commit) {
  throw new Error(`engine/forge is at ${head || 'unknown'} but engine/forge.pin.json pins ${pin.commit} (${pin.tag}).`);
}

const javaVersion = capture('java', ['-version']);
const major = /version "(\d+)/.exec(javaVersion)?.[1];
if (!major || Number(major) < 17) {
  throw new Error(`Java 17+ is required to build Forge (found: ${major ?? 'none'}).`);
}
if (!capture('mvn', ['-v']).includes('Apache Maven')) {
  throw new Error('Apache Maven is required (mvn not found on PATH).');
}

const desktopJar = path.join(forgeDir, 'forge-gui-desktop', 'target', `forge-gui-desktop-${pin.version}-jar-with-dependencies.jar`);
const needForge = args.has('--force') || !mavenRepoHas(pin) || (!args.has('--skip-cli') && !existsSync(desktopJar));
if (needForge) {
  const module = args.has('--skip-cli') ? 'forge-gui' : 'forge-gui-desktop';
  // Run from inside engine/forge: Forge's .mvn/maven.config passes `--settings ./.mvn/local-settings.xml`,
  // a path Maven resolves against the working directory.
  run('mvn', ['-B', '-q', '-f', 'pom.xml', '-pl', module, '-am', 'install', '-DskipTests', '-Dcheckstyle.skip', '-Dmaven.javadoc.skip=true'], { cwd: forgeDir });
} else {
  console.log(`Forge ${pin.version} already installed; use --force to rebuild.`);
}

run('mvn', ['-B', '-q', '-f', 'pom.xml', 'package', '-DskipTests', `-Dforge.commit=${pin.commit}`], { cwd: path.join(repoRoot, 'engine', 'bridge') });
console.log(`Bridge ready: ${path.join('engine', 'bridge', 'target', 'mana-lab-bridge.jar')} (Forge ${pin.tag} @ ${pin.commit.slice(0, 10)})`);
