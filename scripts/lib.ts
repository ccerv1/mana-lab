import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const repoRoot = path.resolve(import.meta.dirname, '..');

export interface ForgePin {
  repository: string;
  tag: string;
  commit: string;
  version: string;
}

export function readPin(): ForgePin {
  return JSON.parse(readFileSync(path.join(repoRoot, 'engine', 'forge.pin.json'), 'utf8')) as ForgePin;
}

/** Runs a command with an argument array (never through a shell) and fails loudly. */
export function run(cmd: string, args: string[], opts: SpawnSyncOptions = {}): string {
  const shown = `${cmd} ${args.join(' ')}`;
  console.log(`$ ${shown}`);
  const r = spawnSync(cmd, args, { stdio: opts.stdio ?? 'inherit', encoding: 'utf8', ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(`command failed (${r.status}): ${shown}`);
  }
  return typeof r.stdout === 'string' ? r.stdout : '';
}

export function capture(cmd: string, args: string[], opts: SpawnSyncOptions = {}): string {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  if (r.error || r.status !== 0) return '';
  return `${r.stdout ?? ''}${r.stderr ?? ''}`;
}

export function mavenRepoHas(pin: ForgePin): boolean {
  const m2 = path.join(os.homedir(), '.m2', 'repository', 'forge', 'forge-gui', pin.version, `forge-gui-${pin.version}.jar`);
  return existsSync(m2);
}
