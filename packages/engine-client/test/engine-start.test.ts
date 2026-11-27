import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EngineClient, EngineExitedError } from '../src/index.js';

// Spec 20.3: engine initialization failure. No Java needed: the "engine" never starts.
describe('engine start failures', () => {
  const base = () => ({ bridgeJar: 'missing.jar', forgeAssetsDir: tmpdir(), forgeHome: mkdtempSync(path.join(tmpdir(), 'manalab-start-')), initTimeoutMs: 60_000 });

  it('fails fast with a clear error when Java cannot be started', async () => {
    const t0 = Date.now();
    const err = await EngineClient.start({ ...base(), javaPath: path.join(tmpdir(), 'no-such-java-binary') }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EngineExitedError);
    expect((err as Error).message).toMatch(/Java could not be started: .*ENOENT/);
    expect(Date.now() - t0).toBeLessThan(10_000); // not the 60 s initialization timeout
  });

  it('reports a process that exits during initialization', async () => {
    // `node` treats the JVM flags as an unknown option and exits with an error code.
    const err = await EngineClient.start({ ...base(), javaPath: process.execPath }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EngineExitedError);
    expect((err as EngineExitedError).exitCode).not.toBe(0);
  });
});
