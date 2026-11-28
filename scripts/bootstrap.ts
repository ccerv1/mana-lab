/** First-time setup: fetch the pinned Forge sources, then build the engine. */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { readPin, repoRoot, run } from './lib.js';

const pin = readPin();
if (!existsSync(path.join(repoRoot, 'engine', 'forge', 'pom.xml'))) {
  run('git', ['-C', repoRoot, 'submodule', 'update', '--init', '--depth', '1', 'engine/forge']);
}
console.log(`Forge pinned at ${pin.tag} (${pin.commit}).`);
run(process.execPath, ['--import', 'tsx', path.join(repoRoot, 'scripts', 'build-engine.ts'), ...process.argv.slice(2)]);
