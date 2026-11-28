import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { Store } from '@mana-lab/database';
import type { DecisionRequest, DecisionResponse, GameCompleted, GameDescription, GameEvent, GameReveal, GameState } from '@mana-lab/domain';
import type { EngineClient } from '@mana-lab/engine-client';
import type { PlayEvent, PlayMessage, PlaySeat, PlaySnapshot, StartPlayInput } from '../shared/play.js';

export type { PlayEvent, PlayMessage, PlaySeat, PlaySnapshot, StartPlayInput };

const MAX_EVENTS_IN_MEMORY = 600;
const EVENT_FLUSH_MS = 40;

export interface GameServiceDeps {
  store: Store;
  startEngine: () => Promise<EngineClient>;
  stopEngine: (client: EngineClient) => Promise<void>;
}

interface Active {
  snapshot: PlaySnapshot;
  client: EngineClient;
  dispose: () => void;
  pendingEvents: GameEvent[];
  unsavedEvents: GameEvent[];
  /** A board snapshot whenever the turn or step changes, for replays. */
  snapshots: Array<{ afterSequence: number; state: GameState }>;
  lastSequence: number;
  snapshotsSaved?: number;
  flushTimer: NodeJS.Timeout | null;
  finished: boolean;
}

/**
 * Runs interactive games (spec 2.4): one game at a time on its own engine process. Forge runs the
 * game and decides everything; this service starts it with exact deck versions, relays what Forge
 * publishes for the recorded perspective (already filtered for hidden information by the bridge),
 * forwards the player's answers, and records the game (deck versions, Forge commit, outcome, full
 * event log). It never interprets the rules.
 */
export class GameService extends EventEmitter<{ event: [PlayEvent] }> {
  private active: Active | null = null;
  private starting = false;

  constructor(private readonly deps: GameServiceDeps) {
    super();
  }

  snapshot(): PlaySnapshot | null {
    return this.active ? structuredClone(this.active.snapshot) : null;
  }

  get running(): boolean {
    return !!this.active && !this.active.finished;
  }

  async start(input: StartPlayInput): Promise<PlaySnapshot> {
    if (this.running || this.starting) throw new Error('A game is already in progress. Finish or abandon it first.');
    this.validateMode(input);
    this.starting = true;
    let client: EngineClient | null = null;
    try {
      if (this.active) this.close();
      const versions = input.seats.map((s) => {
        const v = this.deps.store.decks.getVersion(s.deckVersionId);
        if (!v) throw new Error('Deck version not found');
        const deck = this.deps.store.decks.getDeck(v.deckId);
        return { v, deckName: deck?.name ?? 'Deck' };
      });
      client = await this.deps.startEngine();
      const caps = client.capabilities;
      const humanSeats = input.seats.flatMap((s, i) => (s.controller === 'human' ? [i as 0 | 1] : []));
      const perspective =
        input.mode === 'human_vs_ai'
          ? ({ type: 'player', seat: humanSeats[0]! } as const)
          : input.mode === 'hotseat'
            ? ({ type: 'decider' } as const)
            : ({ type: 'spectator', revealHands: input.revealHands ?? false } as const);
      const gameId = `g-${randomUUID()}`;
      const desc: GameDescription = await client.createGame({
        gameId,
        players: input.seats.map((s, i) => ({
          name: s.name?.trim() || (s.controller === 'human' ? (input.mode === 'hotseat' ? `Player ${i + 1}` : 'You') : `Forge AI`),
          controller: s.controller,
          deck: versions[i]!.v.dckText,
          aiProfile: s.controller === 'ai' ? (s.aiProfile ?? null) : null,
        })),
        perspective,
        startingSeat: input.startingSeat ?? null,
        seed: input.seed ?? null,
        ...(input.mode === 'ai_vs_ai' ? { playback: { paused: false, delayMs: 600 } } : {}),
      });
      const seats: PlaySeat[] = desc.players.map((p) => {
        const seat = p.seat as 0 | 1;
        const v = versions[seat]!;
        return {
          seat,
          playerId: p.playerId,
          name: p.name,
          controller: p.controller,
          aiProfile: input.seats[seat]!.controller === 'ai' ? (input.seats[seat]!.aiProfile ?? 'Default') : null,
          deckVersionId: v.v.id,
          deckId: v.v.deckId,
          deckName: v.deckName,
          versionNumber: v.v.versionNumber,
        };
      });
      const stops: PlaySnapshot['priorityStops'] = {};
      for (const p of desc.players) if (p.priorityStops) stops[p.playerId] = p.priorityStops;
      const snapshot: PlaySnapshot = {
        gameId,
        mode: input.mode,
        seats,
        perspective: desc.perspective,
        engineCommit: caps?.forgeCommit ?? 'unknown',
        priorityStops: stops,
        state: null,
        decision: null,
        events: [],
        messages: [],
        reveals: [],
        completed: null,
        error: null,
        playback: input.mode === 'ai_vs_ai' ? { paused: false, delayMs: 600 } : null,
      };
      this.deps.store.games.create({
        id: gameId,
        mode: input.mode,
        engineVersion: caps?.forgeVersion ?? 'unknown',
        engineCommit: caps?.forgeCommit ?? 'unknown',
        seed: desc.seed,
        perspective: desc.perspective,
        players: seats.map((s) => ({
          seat: s.seat,
          name: s.name,
          controller: s.controller,
          aiProfile: s.aiProfile,
          deckVersionId: s.deckVersionId,
          forgePlayerId: s.playerId,
        })),
      });
      this.active = { snapshot, client, dispose: () => undefined, pendingEvents: [], unsavedEvents: [], flushTimer: null, finished: false, snapshots: [], lastSequence: 0 };
      this.wire(this.active);
      this.emit('event', { type: 'play.started', snapshot: structuredClone(snapshot) });
      await client.startGame(gameId);
      return structuredClone(snapshot);
    } catch (e) {
      if (client && !this.active) await this.deps.stopEngine(client).catch(() => client?.kill());
      if (this.active && !this.active.finished) this.fail(this.active, (e as Error).message);
      throw e;
    } finally {
      this.starting = false;
    }
  }

  private validateMode(input: StartPlayInput): void {
    const humans = input.seats.filter((s) => s.controller === 'human').length;
    const ok = input.mode === 'human_vs_ai' ? humans === 1 : input.mode === 'hotseat' ? humans === 2 : humans === 0;
    if (!ok) throw new Error(`Seats do not match the ${input.mode} mode`);
  }

  private wire(a: Active): void {
    const { client } = a;
    const id = a.snapshot.gameId;
    const onState = (s: { gameId: string; state: GameState }) => {
      if (s.gameId !== id) return;
      a.snapshot.state = s.state;
      const prev = a.snapshots.at(-1)?.state;
      if (!prev || prev.turn !== s.state.turn || prev.step !== s.state.step || prev.phase !== s.state.phase || s.state.status === 'completed') {
        if (a.snapshots.length < 5_000) a.snapshots.push({ afterSequence: a.lastSequence, state: s.state });
      }
      this.emit('event', { type: 'play.state', gameId: id, state: s.state });
    };
    const onDecision = (d: DecisionRequest) => {
      if (d.gameId !== id) return;
      a.snapshot.decision = d;
      this.emit('event', { type: 'play.decision', gameId: id, decision: d });
    };
    const onEvent = (e: GameEvent) => {
      if (e.gameId !== id) return;
      a.lastSequence = e.sequence;
      a.snapshot.events.push(e);
      if (a.snapshot.events.length > MAX_EVENTS_IN_MEMORY) a.snapshot.events.splice(0, a.snapshot.events.length - MAX_EVENTS_IN_MEMORY);
      a.pendingEvents.push(e);
      a.unsavedEvents.push(e);
      a.flushTimer ??= setTimeout(() => this.flushEvents(a), EVENT_FLUSH_MS);
    };
    const onMessage = (m: { gameId: string; playerId: string | null; title: string | null; message: string | null; level: string }) => {
      if (m.gameId !== id) return;
      const message: PlayMessage = { playerId: m.playerId, title: m.title, message: m.message, level: m.level, at: Date.now() };
      a.snapshot.messages = [...a.snapshot.messages.slice(-49), message];
      this.emit('event', { type: 'play.message', gameId: id, message });
    };
    const onReveal = (r: GameReveal) => {
      if (r.gameId !== id) return;
      a.snapshot.reveals = [...a.snapshot.reveals.slice(-19), r];
      this.emit('event', { type: 'play.reveal', gameId: id, reveal: r });
    };
    const onRejected = (r: { gameId: string; reason: string; playerId: string }) => {
      if (r.gameId !== id) return;
      onMessage({ gameId: id, playerId: r.playerId, title: 'Not allowed', message: r.reason, level: 'warning' });
    };
    const onCompleted = (c: GameCompleted) => {
      if (c.gameId !== id) return;
      this.flushEvents(a);
      a.finished = true;
      a.snapshot.completed = c;
      a.snapshot.decision = null;
      this.deps.store.games.complete(id, c);
      this.saveSnapshots(a);
      this.emit('event', { type: 'play.completed', gameId: id, completed: c });
      void this.deps.stopEngine(client).catch(() => client.kill());
    };
    const onProtocolError = (e: Error) => {
      onMessage({ gameId: id, playerId: null, title: 'Engine protocol error', message: e.message, level: 'error' });
    };
    const onExit = (e: Error) => {
      if (!a.finished) this.fail(a, `The Forge engine stopped unexpectedly (${e.message}). The game was not finished and is not counted.`);
    };
    client.on('game.stateChanged', onState);
    client.on('game.decisionRequested', onDecision);
    client.on('game.event', onEvent);
    client.on('game.message', onMessage);
    client.on('game.reveal', onReveal);
    client.on('game.decisionRejected', onRejected);
    client.on('game.completed', onCompleted);
    client.on('protocolError', onProtocolError);
    client.on('exit', onExit);
    a.dispose = () => {
      client.off('game.stateChanged', onState);
      client.off('game.decisionRequested', onDecision);
      client.off('game.event', onEvent);
      client.off('game.message', onMessage);
      client.off('game.reveal', onReveal);
      client.off('game.decisionRejected', onRejected);
      client.off('game.completed', onCompleted);
      client.off('protocolError', onProtocolError);
      client.off('exit', onExit);
    };
  }

  private flushEvents(a: Active): void {
    if (a.flushTimer) clearTimeout(a.flushTimer);
    a.flushTimer = null;
    if (a.pendingEvents.length) {
      const events = a.pendingEvents.splice(0);
      this.emit('event', { type: 'play.events', gameId: a.snapshot.gameId, events });
    }
    if (a.unsavedEvents.length) {
      const events = a.unsavedEvents.splice(0);
      try {
        this.deps.store.games.appendEvents(a.snapshot.gameId, events);
      } catch (e) {
        a.snapshot.messages.push({ playerId: null, title: 'Could not save the game log', message: (e as Error).message, level: 'error', at: Date.now() });
      }
    }
  }

  private saveSnapshots(a: Active): void {
    if (a.snapshotsSaved === a.snapshots.length) return;
    try {
      // The final board, even if Forge sent no further state after the last event.
      const last = a.snapshot.state;
      if (last && a.snapshots.at(-1)?.state !== last) a.snapshots.push({ afterSequence: a.lastSequence, state: last });
      this.deps.store.games.saveSnapshots(a.snapshot.gameId, a.snapshots);
      a.snapshotsSaved = a.snapshots.length;
    } catch (e) {
      a.snapshot.messages.push({ playerId: null, title: 'Could not save the replay', message: (e as Error).message, level: 'error', at: Date.now() });
    }
  }

  private fail(a: Active, error: string): void {
    this.flushEvents(a);
    this.saveSnapshots(a);
    a.finished = true;
    a.snapshot.error = error;
    a.snapshot.decision = null;
    this.deps.store.games.fail(a.snapshot.gameId, 'error', error);
    this.emit('event', { type: 'play.failed', gameId: a.snapshot.gameId, error });
    void this.deps.stopEngine(a.client).catch(() => a.client.kill());
  }

  private requireRunning(gameId?: string): Active {
    const a = this.active;
    if (!a || a.finished) throw new Error('No game in progress');
    if (gameId && gameId !== a.snapshot.gameId) throw new Error('That game is no longer running');
    return a;
  }

  /** Forwards an answer to the open decision; Forge validates it. */
  async submit(response: DecisionResponse): Promise<{ accepted: boolean }> {
    const a = this.requireRunning();
    const open = a.snapshot.decision;
    const playerId = open && open.decisionId === response.decisionId ? open.playerId : undefined;
    const ack = await a.client.submitDecision(a.snapshot.gameId, { ...response, ...(playerId ? { playerId } : {}) });
    if (a.snapshot.decision?.decisionId === response.decisionId) a.snapshot.decision = null;
    return { accepted: ack.accepted };
  }

  /** Concedes for a human seat (the only human in human-vs-AI; the deciding player in hot-seat). */
  async concede(playerId?: string): Promise<void> {
    const a = this.requireRunning();
    const humans = a.snapshot.seats.filter((s) => s.controller === 'human');
    const who = playerId ?? (humans.length === 1 ? humans[0]!.playerId : (a.snapshot.decision?.playerId ?? humans[0]?.playerId));
    if (!who || !humans.some((h) => h.playerId === who)) throw new Error('Only a human player can concede');
    await a.client.concede(a.snapshot.gameId, who);
  }

  /** Abandons the game without a result. */
  async cancel(): Promise<void> {
    const a = this.requireRunning();
    await a.client.cancelGame(a.snapshot.gameId);
  }

  async setPriorityStops(playerId: string, ownTurn: string[], opponentTurn: string[]): Promise<PlaySnapshot['priorityStops']> {
    const a = this.requireRunning();
    const desc = await a.client.setPriorityStops(a.snapshot.gameId, playerId, ownTurn, opponentTurn);
    for (const p of desc.players) if (p.priorityStops) a.snapshot.priorityStops[p.playerId] = p.priorityStops;
    return structuredClone(a.snapshot.priorityStops);
  }

  async setPlayback(playback: { paused?: boolean; delayMs?: number; step?: boolean }): Promise<{ paused: boolean; delayMs: number }> {
    const a = this.requireRunning();
    const r = await a.client.setPlayback(a.snapshot.gameId, playback);
    a.snapshot.playback = r;
    return r;
  }

  /** Forgets a finished game so the Play screen can start a new one. */
  close(): void {
    const a = this.active;
    if (!a) return;
    if (!a.finished) throw new Error('The game is still running');
    a.dispose();
    this.active = null;
    this.emit('event', { type: 'play.closed', gameId: a.snapshot.gameId });
  }

  /** App shutdown: an unfinished game is recorded as interrupted, never as a result. */
  async shutdown(): Promise<void> {
    const a = this.active;
    if (!a) return;
    if (!a.finished) {
      this.flushEvents(a);
      this.saveSnapshots(a);
      a.finished = true;
      this.deps.store.games.fail(a.snapshot.gameId, 'interrupted', 'Mana Lab was closed during the game');
      await a.client.cancelGame(a.snapshot.gameId).catch(() => undefined);
      await this.deps.stopEngine(a.client).catch(() => a.client.kill());
    }
    a.dispose();
    this.active = null;
  }
}
