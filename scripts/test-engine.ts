/** Runs the bridge's JUnit tests against the pinned Forge build. */
import path from 'node:path';
import { readPin, repoRoot, run } from './lib.js';

const pin = readPin();
run('mvn', ['-B', '-f', path.join(repoRoot, 'engine', 'bridge', 'pom.xml'), 'test', `-Dforge.commit=${pin.commit}`, ...process.argv.slice(2)]);
