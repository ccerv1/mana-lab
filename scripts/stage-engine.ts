/**
 * Copies the engine files a packaged app needs into apps/desktop/build/engine:
 *   mana-lab-bridge.jar, forge.pin.json, and the subset of Forge's res/ used by rules, AI and decks.
 * Music, skins, adventure/quest/conquest content and foreign card-name translations are left out
 * (about 67 MB of files instead of 480 MB on disk).
 *
 *   pnpm engine:stage [--verify]   --verify starts the bridge on the staged copy, validates the bundled decks and plays two games
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, readdirSync } from 'node:fs';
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

function size(p: string): number {
  const s = statSync(p);
  return s.isDirectory() ? readdirSync(p).reduce((n, c) => n + size(path.join(p, c)), 0) : s.size;
}
console.log(`Staged engine for Forge ${pin.tag} in ${path.relative(repoRoot, out)} (${(size(out) / 1e6).toFixed(0)} MB)`);

if (process.argv.includes('--verify')) {
  const { EngineClient } = await import('@mana-lab/engine-client');
  const { readFileSync } = await import('node:fs');
  const client = await EngineClient.start({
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
  console.log(`Verified: Forge ${client.capabilities?.forgeVersion} validated 4 decks and played ${results.length} games from the staged copy.`);
}
