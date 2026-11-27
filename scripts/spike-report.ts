/**
 * Phase 0 evidence run (spec 22, Phase 0). Uses the real engine only.
 *
 *   pnpm spike [--games 100] [--workers 4]
 *
 * Writes docs/spike/phase0-results.json and refreshes fixtures/protocol/*.json with messages
 * captured from the engine (used by contract tests that run without Java).
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cardPerformance, summarizeMatchup } from '@mana-lab/analytics';
import type { DecisionRequest, GameState, SimulationGameResult } from '@mana-lab/domain';
import { EngineClient, resolveDevEnginePaths } from '@mana-lab/engine-client';
import { repoRoot } from './lib.js';

const argv = process.argv.slice(2);
const opt = (name: string, def: number) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? Number(argv[i + 1]) : def;
};
const GAMES = opt('games', 100);
const WORKERS = opt('workers', 4);
const paths = resolveDevEnginePaths(repoRoot);
const deck = (n: string) => readFileSync(path.join(repoRoot, 'resources', 'decks', `${n}.dck`), 'utf8');
const forgeHome = mkdtempSync(path.join(tmpdir(), 'manalab-spike-'));
const fixtures = path.join(repoRoot, 'fixtures', 'protocol');
mkdirSync(fixtures, { recursive: true });
mkdirSync(path.join(repoRoot, 'docs', 'spike'), { recursive: true });

function rssMb(pid: number | undefined): number | null {
  if (!pid || process.platform !== 'linux') return null;
  try {
    const m = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return m?.[1] ? Math.round(Number(m[1]) / 1024) : null;
  } catch {
    return null;
  }
}

function sampler(clients: EngineClient[]) {
  const peaks = clients.map(() => 0);
  const t = setInterval(() => {
    clients.forEach((c, i) => {
      const r = rssMb(c.pid);
      if (r !== null && r > (peaks[i] ?? 0)) peaks[i] = r;
    });
  }, 500);
  return { stop: () => (clearInterval(t), peaks) };
}

const start = (heapMb = 1536) =>
  EngineClient.start({ bridgeJar: paths.bridgeJar, forgeAssetsDir: paths.forgeAssetsDir, forgeHome, heapMb });

const matchup = {
  decks: [
    { id: 'blue-tempo', deck: deck('blue-tempo') },
    { id: 'dark-dreams', deck: deck('dark-dreams') },
  ] as [{ id: string; deck: string }, { id: string; deck: string }],
  startingPlayer: 'alternating' as const,
  baseSeed: 1994,
  maxTurns: 60,
  gameTimeoutMs: 120_000,
};

async function singleWorker() {
  const t0 = Date.now();
  const client = await start(2048);
  const startupMs = Date.now() - t0;
  const s = sampler([client]);
  const t1 = Date.now();
  const { status, results } = await client.runSimulation({ ...matchup, games: GAMES });
  const wallMs = Date.now() - t1;
  const [peak] = s.stop();
  writeFileSync(path.join(fixtures, 'capabilities.json'), `${JSON.stringify(client.capabilities, null, 2)}\n`);
  writeFileSync(path.join(fixtures, 'simulation-game-result.json'), `${JSON.stringify(results[0], null, 2)}\n`);
  await client.shutdown();
  return { startupMs, wallMs, peakRssMb: peak, status, results };
}

async function parallel() {
  const per = Math.ceil(GAMES / WORKERS);
  const t0 = Date.now();
  const clients = await Promise.all(Array.from({ length: WORKERS }, () => start(1536)));
  const startupMs = Date.now() - t0;
  const s = sampler(clients);
  const t1 = Date.now();
  const batches = await Promise.all(
    clients.map((c, i) => c.runSimulation({ ...matchup, games: per, gameIndexOffset: i * per, simulationId: `par-${i}` })),
  );
  const wallMs = Date.now() - t1;
  const peaks = s.stop();
  await Promise.all(clients.map((c) => c.shutdown()));
  return { workers: WORKERS, startupMs, wallMs, peakRssMb: peaks, results: batches.flatMap((b) => b.results) };
}

function key(r: SimulationGameResult) {
  return JSON.stringify([r.gameIndex, r.outcome, r.winnerSeat, r.startingSeat, r.turns, r.players.map((p) => [p.finalLife, p.mulligans])]);
}

async function interactiveProof() {
  const client = await start(2048);
  writeFileSync(path.join(fixtures, 'capabilities.json'), `${JSON.stringify(client.capabilities, null, 2)}\n`);
  const created = await client.createGame({
    players: [
      { name: 'Human', controller: 'human', deck: deck('blue-tempo') },
      { name: 'Forge AI', controller: 'ai', deck: deck('dark-dreams') },
    ],
    seed: 3,
  });
  const decisions: DecisionRequest[] = [];
  let resolveNext: ((d: DecisionRequest) => void) | null = null;
  client.on('game.decisionRequested', (d) => {
    decisions.push(d);
    resolveNext?.(d);
    resolveNext = null;
  });
  const next = () => new Promise<DecisionRequest>((r) => (resolveNext = r));
  let pending = next();
  await client.startGame(created.gameId);
  let d = await pending;
  const firstPrompt = d;
  let landId: string | undefined;
  for (let i = 0; i < 60; i++) {
    if (d.kind === 'priority') {
      landId = d.options.find((o) => /play land/i.test(o.label))?.id;
      if (landId) break;
    }
    pending = next();
    await client.submitDecision(created.gameId, { decisionId: d.decisionId, stateRevision: d.stateRevision, selectedOptionIds: ['button:ok'] });
    d = await pending;
  }
  const before: GameState = await client.getState(created.gameId);
  writeFileSync(path.join(fixtures, 'decision-priority.json'), `${JSON.stringify(d, null, 2)}\n`);
  writeFileSync(path.join(fixtures, 'decision-first.json'), `${JSON.stringify(firstPrompt, null, 2)}\n`);
  writeFileSync(path.join(fixtures, 'game-state-player.json'), `${JSON.stringify(before, null, 2)}\n`);
  pending = next();
  const t = Date.now();
  await client.submitDecision(created.gameId, { decisionId: d.decisionId, stateRevision: d.stateRevision, selectedOptionIds: [landId ?? 'button:ok'] });
  await pending;
  const roundTripMs = Date.now() - t;
  const after = await client.getState(created.gameId);
  const me = after.players.find((p) => p.id === d.playerId);
  const played = me?.battlefield.some((c) => `card:${c.instanceId}` === landId) ?? false;
  await client.cancelGame(created.gameId);
  await client.shutdown();
  return { decisionsBeforeLand: decisions.length, landPlayed: played, decisionRoundTripMs: roundTripMs, kinds: [...new Set(decisions.map((x) => x.kind))] };
}

if (argv.includes('--interactive-only')) {
  // Refresh the interactive proof and its protocol fixtures; keep the benchmark numbers.
  const reportPath = path.join(repoRoot, 'docs', 'spike', 'phase0-results.json');
  const previous = JSON.parse(readFileSync(reportPath, 'utf8')) as Record<string, unknown>;
  previous.interactive = await interactiveProof();
  writeFileSync(reportPath, `${JSON.stringify(previous, null, 2)}\n`);
  console.log(JSON.stringify(previous.interactive, null, 2));
  process.exit(0);
}

const single = await singleWorker();
const par = await parallel();
// Reproducibility: the parallel run used the same seeds (baseSeed + gameIndex) as the single run.
const singleByIndex = new Map(single.results.map((r) => [r.gameIndex, key(r)]));
const comparable = par.results.filter((r) => singleByIndex.has(r.gameIndex));
const identical = comparable.filter((r) => singleByIndex.get(r.gameIndex) === key(r)).length;
const proof = await interactiveProof();

const summary = summarizeMatchup(single.results, 'blue-tempo', 'dark-dreams');
const cards = cardPerformance(single.results, 'blue-tempo').slice(0, 12);
const report = {
  generatedAt: new Date().toISOString(),
  host: { platform: process.platform, cpus: (await import('node:os')).cpus().length, node: process.version },
  forge: paths.forgePin,
  note: 'Blue Tempo and Dark Dreams are placeholder lists pending reconciliation with the owner\'s deck files; results describe engine behaviour, not the real decks.',
  singleWorker: {
    games: GAMES,
    engineStartupMs: single.startupMs,
    wallMs: single.wallMs,
    gamesPerMinute: Math.round((GAMES / single.wallMs) * 60_000 * 10) / 10,
    peakRssMb: single.peakRssMb,
    status: single.status,
  },
  parallel: {
    workers: par.workers,
    games: par.results.length,
    engineStartupMs: par.startupMs,
    wallMs: par.wallMs,
    gamesPerMinute: Math.round((par.results.length / par.wallMs) * 60_000 * 10) / 10,
    peakRssMbPerWorker: par.peakRssMb,
  },
  reproducibility: { comparedGames: comparable.length, identicalAcrossProcesses: identical },
  matchup: summary,
  blueTempoCards: cards,
  interactive: proof,
};
writeFileSync(path.join(repoRoot, 'docs', 'spike', 'phase0-results.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ ...report, matchup: { ...summary, turns: { mean: summary.turns.mean, median: summary.turns.median } }, blueTempoCards: undefined }, null, 2));
