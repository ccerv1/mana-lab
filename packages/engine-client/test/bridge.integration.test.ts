/**
 * Phase 0 acceptance tests against the real Forge engine (no mocks).
 * Requires `pnpm engine:build`; skipped when the bridge jar is missing.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EngineErrorCode,
  GameStateSchema,
  type DecisionRequest,
  type GameCompleted,
  type GameEvent,
  type GameState,
} from '@mana-lab/domain';
import { summarizeMatchup } from '@mana-lab/analytics';
import { EngineClient, EngineRequestError, missingArtifacts, resolveDevEnginePaths } from '../src/index.js';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const paths = resolveDevEnginePaths(repoRoot);
const missing = missingArtifacts(paths);
const deck = (name: string) => readFileSync(path.join(repoRoot, 'resources', 'decks', `${name}.dck`), 'utf8');

/** Collects notifications for one game and lets the test await the next decision. */
class GameObserver {
  readonly decisions: DecisionRequest[] = [];
  readonly events: GameEvent[] = [];
  readonly states: GameState[] = [];
  completed: GameCompleted | null = null;
  private waiters: Array<(d: DecisionRequest) => void> = [];
  private doneWaiters: Array<(c: GameCompleted) => void> = [];

  constructor(
    private readonly client: EngineClient,
    readonly gameId: string,
  ) {
    client.on('game.decisionRequested', this.onDecision);
    client.on('game.event', this.onEvent);
    client.on('game.stateChanged', this.onState);
    client.on('game.completed', this.onCompleted);
  }

  private onDecision = (d: DecisionRequest) => {
    if (d.gameId !== this.gameId) return;
    this.decisions.push(d);
    const w = this.waiters.shift();
    w?.(d);
  };
  private onEvent = (e: GameEvent) => {
    if (e.gameId === this.gameId) this.events.push(e);
  };
  private onState = (s: { gameId: string; state: GameState }) => {
    if (s.gameId === this.gameId) this.states.push(s.state);
  };
  private onCompleted = (c: GameCompleted) => {
    if (c.gameId !== this.gameId) return;
    this.completed = c;
    for (const w of this.doneWaiters.splice(0)) w(c);
  };

  /** Resolves with the next decision that arrives after the call (or the latest unconsumed one). */
  nextDecision(timeoutMs = 60_000): Promise<DecisionRequest> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no decision within timeout')), timeoutMs);
      this.waiters.push((d) => {
        clearTimeout(t);
        resolve(d);
      });
    });
  }

  done(timeoutMs = 60_000): Promise<GameCompleted> {
    if (this.completed) return Promise.resolve(this.completed);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('game did not complete')), timeoutMs);
      this.doneWaiters.push((c) => {
        clearTimeout(t);
        resolve(c);
      });
    });
  }

  dispose() {
    this.client.off('game.decisionRequested', this.onDecision);
    this.client.off('game.event', this.onEvent);
    this.client.off('game.stateChanged', this.onState);
    this.client.off('game.completed', this.onCompleted);
  }
}

describe.skipIf(missing.length > 0)('Forge bridge (real engine)', () => {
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

  it('negotiates capabilities with the pinned Forge build', () => {
    const caps = client.capabilities;
    expect(caps).not.toBeNull();
    expect(caps?.forgeVersion).toBe(paths.forgePin.version);
    expect(caps?.forgeCommit).toBe(paths.forgePin.commit);
    expect(caps?.features.batchSimulation).toBe(true);
    expect(caps?.features.interactivePlay).toBe(true);
    // Only profiles that exist in Forge are offered.
    expect(caps?.aiProfiles).toContain('Default');
  });

  it('validates decks with Forge, including unsupported cards and size problems', async () => {
    const ok = await client.validateDeck(deck('blue-tempo'));
    expect(ok.valid).toBe(true);
    expect(ok.mainCount).toBe(60);

    const bogus = await client.validateDeck('[metadata]\nName=Bogus\n[Main]\n4 Not A Real Card Name\n56 Island\n');
    expect(bogus.valid).toBe(false);
    expect(bogus.unsupportedCards).toContain('Not A Real Card Name');

    const short = await client.validateDeck('[metadata]\nName=Short\n[Main]\n40 Island\n');
    expect(short.valid).toBe(false);
    expect(short.problems.join(' ')).toMatch(/60|minimum|at least/i);
  });

  it('answers malformed protocol input with errors and keeps serving', async () => {
    const before = protocolErrors.length;
    client.writeRawLine('this is not json');
    client.writeRawLine('{"jsonrpc":"2.0","id":"x1","method":"no.such.method"}');
    await expect(client.request('no.such.method', {}, GameStateSchema)).rejects.toMatchObject({
      code: EngineErrorCode.MethodNotFound,
    });
    const h = await client.health();
    expect(h.ready).toBe(true);
    // The two deliberate faults surface as protocol errors on the client, nothing else.
    const caused = protocolErrors.splice(before).map((e) => e.message);
    expect(caused).toHaveLength(2);
    expect(caused[0]).toMatch(/Parse error/);
    expect(caused[1]).toMatch(/unknown request id x1/);
  });

  it('runs a batch of AI-vs-AI games between two custom decks and reports structured results', async () => {
    const { status, results } = await client.runSimulation({
      decks: [
        { id: 'blue-tempo', deck: deck('blue-tempo') },
        { id: 'dark-dreams', deck: deck('dark-dreams') },
      ],
      games: 6,
      startingPlayer: 'alternating',
      baseSeed: 20261127,
      maxTurns: 60,
      gameTimeoutMs: 60_000,
    });
    expect(status.status).toBe('completed');
    expect(results).toHaveLength(6);
    // Alternating starting seats.
    expect(results.map((r) => r.startingSeat)).toEqual([0, 1, 0, 1, 0, 1]);
    for (const r of results) {
      expect(['win', 'draw', 'turn_limit']).toContain(r.outcome);
      expect(r.turns).toBeGreaterThan(0);
      expect(r.players[0]?.cards).toBeDefined();
    }
    const summary = summarizeMatchup(results, 'blue-tempo', 'dark-dreams');
    expect(summary.totalGames).toBe(6);
    expect(summary.winsA + summary.winsB + summary.excludedGames).toBe(6);
  });

  it('plays a genuine human decision: a land chosen in TypeScript is played by Forge', async () => {
    const created = await client.createGame({
      players: [
        { name: 'Tester', controller: 'human', deck: deck('green-aggro') },
        { name: 'Forge AI', controller: 'ai', deck: deck('azorius-control') },
      ],
      seed: 11,
    });
    const human = created.players.find((p) => p.controller === 'human');
    const ai = created.players.find((p) => p.controller === 'ai');
    expect(human && ai).toBeTruthy();
    const obs = new GameObserver(client, created.gameId);
    try {
      let d = obs.nextDecision();
      await client.startGame(created.gameId);

      // Answer pre-game questions (play/draw, mulligan) by keeping defaults, until we have priority
      // with a land to play.
      let decision = await d;
      let landOption: { id: string; cardInstanceId?: string } | undefined;
      for (let guard = 0; guard < 80; guard++) {
        expect(decision.playerId).toBe(human?.playerId);
        if (decision.kind === 'priority') {
          landOption = decision.options.find((o) => o.id.startsWith('card:') && /play land/i.test(o.label));
          if (landOption) break;
        }
        const ok = decision.options.find((o) => o.id === 'button:ok' && !o.disabled);
        d = obs.nextDecision();
        await client.submitDecision(created.gameId, {
          decisionId: decision.decisionId,
          stateRevision: decision.stateRevision,
          selectedOptionIds: [ok ? ok.id : (decision.options.find((o) => !o.disabled)?.id ?? 'button:ok')],
        });
        decision = await d;
      }
      expect(landOption).toBeDefined();

      // A real snapshot, projected for the human: own hand visible, opponent's hidden.
      const before = await client.getState(created.gameId);
      expect(before.perspective).toBe(human?.playerId);
      const me = before.players.find((p) => p.id === human?.playerId);
      const opp = before.players.find((p) => p.id === ai?.playerId);
      expect(me?.hand?.some((c) => c.instanceId === landOption?.cardInstanceId)).toBe(true);
      expect(opp?.hand).toBeUndefined();
      expect(opp?.handSize).toBeGreaterThan(0);
      // The AI's library and hand identities never appear anywhere in the snapshot.
      expect(JSON.stringify(opp?.revealedHand ?? [])).not.toMatch(/Plains|Island|Serra/);

      // Hidden information in the event stream: opponent draws carry no card name.
      const oppDraws = obs.events.filter((e) => e.type === 'card_drawn' && e.playerId === ai?.playerId);
      expect(oppDraws.length).toBeGreaterThan(0);
      expect(oppDraws.every((e) => e.payload.cardName === undefined)).toBe(true);

      // Submit the decision; Forge validates and resolves it.
      const next = obs.nextDecision();
      const ack = await client.submitDecision(created.gameId, {
        decisionId: decision.decisionId,
        stateRevision: decision.stateRevision,
        selectedOptionIds: [landOption!.id],
      });
      expect(ack.accepted).toBe(true);
      const after = await next;
      const stateAfter = await client.getState(created.gameId);
      const land = stateAfter.players
        .find((p) => p.id === human?.playerId)
        ?.battlefield.find((c) => c.instanceId === landOption?.cardInstanceId);
      expect(land).toBeDefined();
      expect(land?.zone).toBe('battlefield');
      expect(obs.events.some((e) => e.type === 'land_played' && e.sourceCardInstanceId === landOption?.cardInstanceId)).toBe(true);
      expect(stateAfter.revision).toBeGreaterThan(before.revision);

      // A duplicate of an answered decision is rejected as stale.
      await expect(
        client.submitDecision(created.gameId, {
          decisionId: decision.decisionId,
          stateRevision: decision.stateRevision,
          selectedOptionIds: [landOption!.id],
        }),
      ).rejects.toMatchObject({ code: EngineErrorCode.StaleDecision });

      // Wrong revision and wrong player are rejected; the decision stays open.
      await expect(
        client.submitDecision(created.gameId, {
          decisionId: after.decisionId,
          stateRevision: after.stateRevision - 1,
          selectedOptionIds: ['button:ok'],
        }),
      ).rejects.toMatchObject({ code: EngineErrorCode.StaleDecision });
      await expect(
        client.submitDecision(created.gameId, {
          decisionId: after.decisionId,
          stateRevision: after.stateRevision,
          playerId: ai!.playerId,
          selectedOptionIds: ['button:ok'],
        }),
      ).rejects.toMatchObject({ code: EngineErrorCode.InvalidDecision });
      // Options Forge did not offer are refused before reaching the engine.
      await expect(
        client.submitDecision(created.gameId, {
          decisionId: after.decisionId,
          stateRevision: after.stateRevision,
          selectedOptionIds: ['player:p999'],
        }),
      ).rejects.toBeInstanceOf(EngineRequestError);

      // Cancellation while Forge waits for the human.
      await client.cancelGame(created.gameId);
      const completed = await obs.done();
      expect(completed.outcome).toBe('cancelled');
    } finally {
      obs.dispose();
    }
  });

  it('runs a spectated AI-vs-AI game with hidden hands and a final result', async () => {
    const created = await client.createGame({
      players: [
        { controller: 'ai', deck: deck('blue-tempo') },
        { controller: 'ai', deck: deck('green-aggro') },
      ],
      perspective: { type: 'spectator', revealHands: false },
      seed: 5,
    });
    const obs = new GameObserver(client, created.gameId);
    try {
      await client.startGame(created.gameId);
      const completed = await obs.done(120_000);
      expect(['win', 'draw']).toContain(completed.outcome);
      expect(obs.decisions).toHaveLength(0);
      expect(obs.states.length).toBeGreaterThan(2);
      expect(obs.states.every((s) => s.players.every((p) => p.hand === undefined))).toBe(true);
      expect(obs.events.filter((e) => e.type === 'card_drawn').every((e) => e.payload.cardName === undefined)).toBe(true);
      // Sequence numbers are strictly increasing.
      const seqs = obs.events.map((e) => e.sequence);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    } finally {
      obs.dispose();
    }
  });

  it('never emitted an invalid protocol message', () => {
    expect(protocolErrors.map((e) => e.message)).toEqual([]);
  });
});
