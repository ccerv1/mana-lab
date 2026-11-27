/**
 * Phase 3 acceptance at the protocol level: complete games against Forge's AI with each of the
 * owner's decks on the human side, every decision answered through the bridge with options Forge
 * offered (seeded random-legal robot). Proves both decks are playable end to end, that every
 * decision kind that comes up is representable, and that hidden information stays hidden.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EngineErrorCode, type DecisionRequest, type GameCompleted, type GameEvent, type GameReveal, type GameState } from '@mana-lab/domain';
import { EngineClient, EngineRequestError, missingArtifacts, resolveDevEnginePaths } from '../src/index.js';
import { RobotPlayer, type RobotStats } from './robot-player.js';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const paths = resolveDevEnginePaths(repoRoot);
const deck = (name: string) => readFileSync(path.join(repoRoot, 'resources', 'decks', `${name}.dck`), 'utf8');

interface PlayedGame {
  completed: GameCompleted;
  stats: RobotStats;
  states: GameState[];
  events: GameEvent[];
  errors: string[];
  reveals: GameReveal[];
  conceded: boolean;
  humanId: string;
  aiId: string;
}

async function playFullGame(client: EngineClient, humanDeck: string, aiDeck: string, seed: number, maxTurns = 40): Promise<PlayedGame> {
  const created = await client.createGame({
    players: [
      { name: 'Robot', controller: 'human', deck: deck(humanDeck) },
      { name: 'Forge AI', controller: 'ai', deck: deck(aiDeck) },
    ],
    seed,
  });
  const gameId = created.gameId;
  const humanId = created.players.find((p) => p.controller === 'human')!.playerId;
  const aiId = created.players.find((p) => p.controller === 'ai')!.playerId;
  const robot = new RobotPlayer(seed);
  const states: GameState[] = [];
  const events: GameEvent[] = [];
  const errors: string[] = [];
  const reveals: GameReveal[] = [];
  let turn = 0;
  let conceded = false;

  const submit = (d: DecisionRequest, response: Parameters<EngineClient['submitDecision']>[1], retry = true) =>
    client.submitDecision(gameId, response).catch((e: unknown) => {
      if (e instanceof EngineRequestError && e.code === EngineErrorCode.StaleDecision) return; // superseded by a newer decision
      errors.push(`${d.kind}/${String(d.metadata.forgeInput ?? d.interaction)}: ${(e as Error).message}`);
      if (!retry) return;
      // Keep the game moving with the plainest legal answer.
      const first = d.options.find((o) => !o.disabled);
      const fallback = d.cancellable ? { cancelled: true } : first ? { selectedOptionIds: [first.id] } : { confirmed: true };
      return submit(d, { decisionId: d.decisionId, stateRevision: d.stateRevision, ...fallback }, false);
    });

  const onState = (s: { gameId: string; state: GameState }) => {
    if (s.gameId !== gameId) return;
    states.push(s.state);
    turn = s.state.turn;
    if (turn > maxTurns && !conceded) {
      conceded = true;
      void client.concede(gameId, humanId).catch((e: Error) => errors.push(`concede: ${e.message}`));
    }
  };
  const onEvent = (e: GameEvent) => {
    if (e.gameId === gameId) events.push(e);
  };
  const onReveal = (r: GameReveal) => {
    if (r.gameId === gameId) reveals.push(r);
  };
  const onDecision = (d: DecisionRequest) => {
    if (d.gameId !== gameId) return;
    if (d.playerId !== humanId) errors.push(`decision for ${d.playerId}, not the human`);
    let response;
    try {
      response = robot.answer(d, turn);
    } catch (e) {
      errors.push((e as Error).message);
      void client.cancelGame(gameId);
      return;
    }
    void submit(d, response);
  };
  client.on('game.stateChanged', onState);
  client.on('game.event', onEvent);
  client.on('game.decisionRequested', onDecision);
  client.on('game.reveal', onReveal);
  try {
    const completed = await new Promise<GameCompleted>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`game ${humanDeck} vs ${aiDeck} did not finish`)), 420_000);
      const onDone = (c: GameCompleted) => {
        if (c.gameId !== gameId) return;
        clearTimeout(timer);
        client.off('game.completed', onDone);
        resolve(c);
      };
      client.on('game.completed', onDone);
      void client.startGame(gameId);
    });
    return { completed, stats: robot.stats, states, events, errors, reveals, conceded, humanId, aiId };
  } finally {
    client.off('game.stateChanged', onState);
    client.off('game.event', onEvent);
    client.off('game.decisionRequested', onDecision);
    client.off('game.reveal', onReveal);
  }
}

function expectNoLeaks(g: PlayedGame) {
  // The AI's hand is never listed to the human (only its size), and its draws carry no card names.
  for (const s of g.states) {
    expect(s.perspective).toBe(g.humanId);
    const ai = s.players.find((p) => p.id === g.aiId)!;
    expect(ai.hand).toBeUndefined();
    expect(s.players.find((p) => p.id === g.humanId)!.hand).toBeDefined();
  }
  const aiDraws = g.events.filter((e) => e.type === 'card_drawn' && e.playerId === g.aiId);
  expect(aiDraws.every((e) => e.payload.cardName === undefined)).toBe(true);
  // Forge's "AI can't play these cards well" notice names cards in the AI's library: never sent.
  expect(g.reveals.filter((r) => /can.?t play these cards/i.test(r.message ?? ''))).toEqual([]);
}

describe.skipIf(missingArtifacts(paths).length > 0)('complete games against Forge AI (real engine)', () => {
  let client: EngineClient;
  const protocolErrors: Error[] = [];

  beforeAll(async () => {
    client = await EngineClient.start({
      bridgeJar: paths.bridgeJar,
      forgeAssetsDir: paths.forgeAssetsDir,
      forgeHome: mkdtempSync(path.join(tmpdir(), 'manalab-forge-home-')),
      heapMb: 2048,
    });
    client.on('protocolError', (e) => protocolErrors.push(e));
  });
  afterAll(async () => {
    await client?.shutdown();
  });

  for (const [human, ai, seed] of [
    ['blue-tempo', 'dark-dreams', 3],
    ['dark-dreams', 'blue-tempo', 4],
    // Creature decks on both sides: attacks, blocks and combat damage.
    ['blue-tempo', 'green-aggro', 7],
  ] as const) {
    it(`plays ${human} (human) against ${ai} (Forge AI) to the end`, async () => {
      const g = await playFullGame(client, human, ai, seed);
      console.log(
        `${human} vs ${ai}: ${g.completed.outcome} (winner ${g.completed.winnerPlayerId ?? '-'}, ${g.completed.reason ?? ''}) in ${g.completed.turns} turns; ` +
          `${g.stats.decisions} decisions, ${g.stats.actionsTaken} actions, ${g.stats.rejected} rejected clicks${g.conceded ? ', conceded at the turn limit' : ''}\n` +
          `kinds: ${JSON.stringify(g.stats.kinds)}\ninputs: ${JSON.stringify(g.stats.forgeInputs)}`,
      );
      expect(g.errors).toEqual([]);
      expect(g.stats.loopsBroken ?? 0).toBe(0); // the same prompt never came back endlessly
      expect(['win', 'draw']).toContain(g.completed.outcome);
      expect(g.stats.actionsTaken).toBeGreaterThan(3);
      expect(g.events.some((e) => e.type === 'land_played' && e.playerId === g.humanId)).toBe(true);
      expect(g.events.some((e) => e.type === 'spell_cast' && e.playerId === g.humanId)).toBe(true);
      expectNoLeaks(g);
    }, 450_000);
  }

  it('concedes cleanly at any moment, including while the AI is acting', async () => {
    // Conceding from the state stream hits arbitrary points of the game (AI turns, resolution).
    for (let seed = 1; seed <= 10; seed++) {
      const g = await playFullGame(client, 'blue-tempo', 'green-aggro', seed, 1 + (seed % 3));
      expect(g.errors).toEqual([]);
      expect(g.completed).toMatchObject({ outcome: 'win', winnerPlayerId: g.aiId, error: null });
      expect(g.completed.players.find((p) => p.playerId === g.humanId)?.lossReason).toBe('Conceded');
    }
  }, 300_000);

  it('never emitted an invalid protocol message', () => {
    expect(protocolErrors.map((e) => e.message)).toEqual([]);
  });
});
