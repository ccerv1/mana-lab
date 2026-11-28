/**
 * Copies the engine files a packaged app needs into apps/desktop/build/engine:
 *   mana-lab-bridge.jar, forge.pin.json, and the subset of Forge's res/ used by rules, AI and decks.
 * Music, skins, adventure/quest/conquest content and foreign card-name translations are left out
 * (about 67 MB of files instead of 480 MB on disk).
 *
 * It also links a private Java runtime (jlink) into build/engine/jre with only the JDK modules the
 * bridge uses, so the packaged app needs no Java installation. The runtime is built for the OS and
 * CPU of the JDK that runs jlink, so each platform's installer is built on that platform.
 *
 *   pnpm engine:stage [--verify] [--no-jre]
 *     --verify  starts the bridge on the staged copy (with the staged runtime), validates the bundled
 *               decks and plays two games
 *     --no-jre  skip the runtime (the app then needs Java 17+ installed)
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readPin, repoRoot } from './lib.js';

const pin = readPin();
const res = path.join(repoRoot, 'engine', 'forge', 'forge-gui', 'res');
const jar = path.join(repoRoot, 'engine', 'bridge', 'target', 'mana-lab-bridge.jar');
const out = path.join(repoRoot, 'apps', 'desktop', 'build', 'engine');

/** Directories of res/ the engine reads for constructed play. */
const RES_DIRS = ['cardsfolder', 'editions', 'tokenscripts', 'blockdata', 'formats', 'ai', 'lists', 'defaults', 'setlookup', 'effects'];
const RES_FILES = ['languages/en-US.properties'];

for (const p of [jar, res]) {
  if (!existsSync(p)) throw new Error(`missing ${p}; run pnpm engine:build first`);
}
rmSync(out, { recursive: true, force: true });
const targetRes = path.join(out, 'forge-gui', 'res');
mkdirSync(targetRes, { recursive: true });
for (const d of RES_DIRS) {
  if (existsSync(path.join(res, d))) cpSync(path.join(res, d), path.join(targetRes, d), { recursive: true });
}
for (const f of RES_FILES) {
  mkdirSync(path.dirname(path.join(targetRes, f)), { recursive: true });
  cpSync(path.join(res, f), path.join(targetRes, f));
}
cpSync(jar, path.join(out, 'mana-lab-bridge.jar'));
cpSync(path.join(repoRoot, 'engine', 'forge.pin.json'), path.join(out, 'forge.pin.json'));
cpSync(path.join(repoRoot, 'engine', 'forge', 'LICENSE'), path.join(out, 'FORGE-LICENSE.txt'));
writeFileSync(path.join(out, 'java-dependencies.json'), `${JSON.stringify(javaDependencies(jar), null, 2)}\n`);

/**
 * Third-party notices (spec 19.4): the Maven artifacts shaded into the bridge jar, read from the
 * pom.properties / pom.xml files the shade plugin keeps under META-INF/maven.
 */
function javaDependencies(jarFile: string) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'manalab-poms-'));
  const jarTool = path.join(path.dirname(jlinkPath()), process.platform === 'win32' ? 'jar.exe' : 'jar');
  execFileSync(existsSync(jarTool) ? jarTool : 'jar', ['xf', path.resolve(jarFile), 'META-INF/maven'], { cwd: tmp, stdio: 'ignore' });
  const root = path.join(tmp, 'META-INF', 'maven');
  const deps: Array<{ group: string; artifact: string; version: string; licenses: string[]; url: string | null }> = [];
  for (const group of existsSync(root) ? readdirSync(root) : []) {
    for (const artifact of readdirSync(path.join(root, group))) {
      const dir = path.join(root, group, artifact);
      const props = existsSync(path.join(dir, 'pom.properties')) ? readFileSync(path.join(dir, 'pom.properties'), 'utf8') : '';
      const pom = existsSync(path.join(dir, 'pom.xml')) ? readFileSync(path.join(dir, 'pom.xml'), 'utf8') : '';
      const licenseBlock = pom.match(/<licenses>([\s\S]*?)<\/licenses>/)?.[1] ?? '';
      const licenses = [...licenseBlock.matchAll(/<name>\s*([^<]+?)\s*<\/name>/g)].map((m) => m[1]!);
      const projectUrl = pom.replace(/<parent>[\s\S]*?<\/parent>/, '').replace(/<licenses>[\s\S]*?<\/licenses>/, '').match(/<url>\s*([^<]+?)\s*<\/url>/)?.[1] ?? null;
      deps.push({ group, artifact, version: props.match(/^version=(.*)$/m)?.[1]?.trim() ?? '', licenses, url: projectUrl });
    }
  }
  rmSync(tmp, { recursive: true, force: true });
  return deps.sort((a, b) => `${a.group}:${a.artifact}`.localeCompare(`${b.group}:${b.artifact}`));
}

/**
 * JDK modules the bridge and Forge use (jdeps --print-module-deps on the bridge jar), plus charsets
 * and zipfs for file handling. Re-run jdeps after a Forge upgrade.
 */
export const JRE_MODULES = [
  'java.base',
  'java.compiler',
  'java.desktop',
  'java.management',
  'java.naming',
  'java.net.http',
  'java.scripting',
  'java.security.jgss',
  'java.sql',
  'jdk.httpserver',
  'jdk.sctp',
  'jdk.unsupported',
  'jdk.charsets',
  'jdk.zipfs',
];

function jlinkPath(): string {
  const exe = process.platform === 'win32' ? 'jlink.exe' : 'jlink';
  const home = process.env.JAVA_HOME;
  if (home && existsSync(path.join(home, 'bin', exe))) return path.join(home, 'bin', exe);
  return exe;
}

const jreDir = path.join(out, 'jre');
const javaExe = path.join(jreDir, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
if (!process.argv.includes('--no-jre')) {
  const jlink = jlinkPath();
  // Argument array, no shell (AGENTS.md 6).
  execFileSync(
    jlink,
    ['--add-modules', JRE_MODULES.join(','), '--output', jreDir, '--strip-debug', '--no-header-files', '--no-man-pages', '--compress=zip-6'],
    { stdio: 'inherit' },
  );
  // java -version prints to stderr.
  const version = spawnSync(javaExe, ['-version'], { encoding: 'utf8' }).stderr ?? '';
  console.log(`Linked Java runtime ${(version.match(/version "([^"]+)"/) ?? [])[1] ?? ''} into ${path.relative(repoRoot, jreDir)}`);
}

function size(p: string): number {
  const s = statSync(p);
  return s.isDirectory() ? readdirSync(p).reduce((n, c) => n + size(path.join(p, c)), 0) : s.size;
}
console.log(`Staged engine for Forge ${pin.tag} in ${path.relative(repoRoot, out)} (${(size(out) / 1e6).toFixed(0)} MB)`);

if (process.argv.includes('--verify')) {
  const { EngineClient } = await import('@mana-lab/engine-client');
  const { readFileSync } = await import('node:fs');
  const client = await EngineClient.start({
    ...(existsSync(javaExe) ? { javaPath: javaExe } : {}),
    bridgeJar: path.join(out, 'mana-lab-bridge.jar'),
    forgeAssetsDir: path.join(out, 'forge-gui') + path.sep,
    forgeHome: mkdtempSync(path.join(tmpdir(), 'manalab-stage-')),
  });
  const deck = (n: string) => readFileSync(path.join(repoRoot, 'resources', 'decks', `${n}.dck`), 'utf8');
  for (const n of ['blue-tempo', 'dark-dreams', 'azorius-control', 'green-aggro']) {
    const v = await client.validateDeck(deck(n));
    if (!v.valid) throw new Error(`${n} invalid on staged engine: ${v.problems.join('; ')}`);
  }
  const { results } = await client.runSimulation({
    decks: [
      { id: 'a', deck: deck('blue-tempo') },
      { id: 'b', deck: deck('dark-dreams') },
    ],
    games: 2,
    baseSeed: 1,
  });
  await client.shutdown();
  if (results.length !== 2 || results.some((r) => r.outcome === 'error')) throw new Error(`staged engine failed: ${JSON.stringify(results)}`);
  console.log(
    `Verified: Forge ${client.capabilities?.forgeVersion} validated 4 decks and played ${results.length} games from the staged copy${existsSync(javaExe) ? ' on the bundled Java runtime' : ''}.`,
  );
}
