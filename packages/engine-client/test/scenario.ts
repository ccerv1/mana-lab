/**
 * Card-interaction scenarios (spec 20.2): put Forge into a known board state with Forge's own
 * game-state format, then act as the human player by clicking the options Forge offers (matched by
 * Forge's labels) and observe what Forge did. Nothing here knows the rules; the assertions in the
 * tests describe the expected outcome of each interaction.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { CardInstanceView, DecisionOption, DecisionRequest, DecisionResponse, GameEvent, GameState } from '@mana-lab/domain';
import type { EngineClient } from '../src/index.js';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const deck = (name: string) => readFileSync(path.join(repoRoot, 'resources', 'decks', `${name}.dck`), 'utf8');

/** Every step Forge has, so the human gets priority wherever the scenario needs to act. */
const ALL_STOPS = ['UPKEEP', 'DRAW', 'MAIN1', 'COMBAT_BEGIN', 'COMBAT_DECLARE_ATTACKERS', 'COMBAT_DECLARE_BLOCKERS', 'COMBAT_DAMAGE', 'COMBAT_END', 'MAIN2', 'END_OF_TURN'];

type Matcher = string | RegExp | ((o: DecisionOption) => boolean);
const matches = (m: Matcher, o: DecisionOption) =>
  typeof m === 'function' ? m(o) : typeof m === 'string' ? o.label.toLowerCase().includes(m.toLowerCase()) || o.id === m : m.test(o.label);

export class Scenario {
  readonly events: GameEvent[] = [];
  state!: GameState;
  humanId = '';
  aiId = '';
  private latest: DecisionRequest | null = null;
  private lastAt = 0;
  private answered = new Set<string>();
  private completed = false;
  private readonly offs: Array<() => void> = [];

  private constructor(
    private readonly client: EngineClient,
    readonly gameId: string,
  ) {
    const on = <E extends 'game.stateChanged' | 'game.decisionRequested' | 'game.event' | 'game.completed'>(event: E, fn: (...a: never[]) => void) => {
      (client.on as (e: string, f: (...a: never[]) => void) => void)(event, fn);
      this.offs.push(() => (client.off as (e: string, f: (...a: never[]) => void) => void)(event, fn));
    };
    on('game.stateChanged', (s: { gameId: string; state: GameState }) => {
      if (s.gameId === gameId) this.state = s.state;
    });
    on('game.decisionRequested', (d: DecisionRequest) => {
      if (d.gameId !== gameId) return;
      this.latest = d;
      this.lastAt = Date.now();
    });
    on('game.event', (e: GameEvent) => {
      if (e.gameId === gameId) this.events.push(e);
    });
    on('game.completed', (c: { gameId: string }) => {
      if (c.gameId === gameId) this.completed = true;
    });
  }

  /**
   * Starts a game (human = seat 0 = "human" in the setup text, Forge AI = seat 1 = "ai"), keeps
   * the opening hand, and applies the setup at the human's first priority.
   */
  static async start(client: EngineClient, setup: string, opts: { humanDeck?: string; aiDeck?: string; seed?: number } = {}): Promise<Scenario> {
    const created = await client.createGame({
      players: [
        { name: 'Human', controller: 'human', deck: deck(opts.humanDeck ?? 'blue-tempo') },
        { name: 'Forge AI', controller: 'ai', deck: deck(opts.aiDeck ?? 'dark-dreams') },
      ],
      startingSeat: 0,
      seed: opts.seed ?? 1,
    });
    const s = new Scenario(client, created.gameId);
    s.humanId = created.players[0]!.playerId;
    s.aiId = created.players[1]!.playerId;
    await client.setPriorityStops(created.gameId, s.humanId, ALL_STOPS, ALL_STOPS);
    await client.startGame(created.gameId);
    // Keep / play first until the human holds priority.
    for (let i = 0; i < 20; i++) {
      const d = await s.decision();
      if (d.kind === 'priority') break;
      await s.answer(d, { selectedOptionIds: ['button:ok'] }, false);
    }
    await client.setupState(created.gameId, setup);
    // Forge redraws the open prompt for the new board.
    await new Promise((r) => setTimeout(r, 300));
    s.answered.clear();
    return s;
  }

  /** The human's newest open decision, once Forge has stopped redrawing it. */
  async decision(timeoutMs = 30_000): Promise<DecisionRequest> {
    const t0 = Date.now();
    for (;;) {
      if (this.completed) throw new Error('the game ended');
      const d = this.latest;
      if (d && !this.answered.has(d.decisionId) && Date.now() - this.lastAt > 150) {
        if (d.playerId !== this.humanId) throw new Error(`decision for ${d.playerId}`);
        return d;
      }
      if (Date.now() - t0 > timeoutMs) throw new Error(`no decision within ${timeoutMs} ms (last: ${d?.kind} "${d?.prompt.slice(0, 80)}")`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  private async answer(d: DecisionRequest, r: Omit<DecisionResponse, 'decisionId' | 'stateRevision'>, wait = true) {
    this.answered.add(d.decisionId);
    try {
      await this.client.submitDecision(this.gameId, { decisionId: d.decisionId, stateRevision: d.stateRevision, ...r });
    } catch (e) {
      // Forge rejected the answer; the decision is still open.
      this.answered.delete(d.decisionId);
      throw e;
    }
    if (wait) await new Promise((res) => setTimeout(res, 50));
  }

  /** Clicks the offered option matching `m` (by label or id) in the current decision. */
  async click(m: Matcher, kind?: DecisionRequest['kind']): Promise<DecisionOption> {
    const d = await this.decision();
    if (kind && d.kind !== kind) throw new Error(`expected ${kind}, got ${d.kind}: "${d.prompt.slice(0, 100)}" [${d.options.map((o) => o.label).join(' | ')}]`);
    const o = d.options.find((x) => !x.disabled && matches(m, x));
    if (!o) throw new Error(`no option matching ${String(m)} in ${d.interaction}:${d.kind} "${d.prompt.slice(0, 100)}": [${d.options.map((x) => `${x.id}=${x.label}${x.disabled ? '(disabled)' : ''}`).join(' | ')}]`);
    await this.answer(d, { selectedOptionIds: [o.id] });
    return o;
  }

  /** Answers a dialog decision. */
  async respond(r: Omit<DecisionResponse, 'decisionId' | 'stateRevision'>, kind?: DecisionRequest['kind']): Promise<DecisionRequest> {
    const d = await this.decision();
    if (kind && d.kind !== kind) throw new Error(`expected ${kind}, got ${d.interaction}:${d.kind} "${d.prompt.slice(0, 100)}"`);
    await this.answer(d, r);
    return d;
  }

  /**
   * Casts or activates the card named `name` at the human's priority: Forge's labelled option when
   * listed, otherwise a click on the card itself (allowed at priority; Forge decides what it means).
   * Forge's list of highlighted cards is not refreshed after a developer-mode state setup.
   */
  async play(name: string, action: RegExp = /cast spell|activate ability|play land/): Promise<void> {
    const d = await this.decision();
    if (d.kind !== 'priority') throw new Error(`expected priority, got ${d.kind}: "${d.prompt.slice(0, 100)}"`);
    const labelled = d.options.find((o) => !o.disabled && o.label.includes(name) && action.test(o.label));
    if (labelled) {
      await this.answer(d, { selectedOptionIds: [labelled.id] });
      return;
    }
    const me = this.player('human');
    const card = [...(me.hand ?? []), ...me.battlefield].find((c) => c.name === name);
    if (!card) throw new Error(`${name} is not in the human's hand or on the battlefield`);
    await this.answer(d, { selectedOptionIds: [`card:${card.instanceId}`] });
  }

  /** Lets Forge pay the open cost automatically. */
  async autoPay(): Promise<void> {
    await this.click('button:ok', 'pay_cost');
  }

  /** Passes priority until `until` holds (checked before each pass) or the game ends. */
  async passUntil(until: (s: Scenario, d: DecisionRequest) => boolean, max = 60): Promise<DecisionRequest | null> {
    for (let i = 0; i < max; i++) {
      let d: DecisionRequest;
      try {
        d = await this.decision();
      } catch (e) {
        if (this.completed) return null;
        throw e;
      }
      if (until(this, d)) return d;
      if (d.kind !== 'priority') throw new Error(`unexpected ${d.interaction}:${d.kind} while passing: "${d.prompt.slice(0, 120)}"`);
      await this.answer(d, { selectedOptionIds: ['button:ok'] });
    }
    throw new Error('condition not reached');
  }

  /** Passes until the stack is empty again (everything resolved). */
  resolveStack(): Promise<DecisionRequest | null> {
    return this.passUntil((s, d) => d.kind !== 'priority' || s.state.stack.length === 0);
  }

  /**
   * Resolves everything: passes priority until the stack is empty, lets Forge pay costs, says yes
   * to confirmations and keeps trigger order. Any other question goes to `other` (return false to
   * fail the scenario with a clear message).
   */
  async settle(other?: (d: DecisionRequest) => Promise<boolean>, max = 80): Promise<void> {
    for (let i = 0; i < max; i++) {
      const d = await this.decision();
      if (d.kind === 'priority') {
        if (this.state.stack.length === 0) return;
        await this.answer(d, { selectedOptionIds: ['button:ok'] });
      } else if (d.kind === 'pay_cost' && d.options.some((o) => o.id === 'button:ok' && !o.disabled)) {
        await this.answer(d, { selectedOptionIds: ['button:ok'] });
      } else if (d.kind === 'confirm' && d.interaction === 'prompt') {
        await this.answer(d, { selectedOptionIds: ['button:ok'] });
      } else if (d.kind === 'confirm') {
        await this.answer(d, d.options.length ? { selectedOptionIds: [d.options[0]!.id] } : { confirmed: true });
      } else if (d.kind === 'order_items') {
        await this.answer(d, { selectedOptionIds: d.options.map((o) => o.id) });
      } else if (!other || !(await other(d))) {
        throw new Error(`unhandled ${d.interaction}:${d.kind} "${d.prompt.slice(0, 120)}" [${d.options.map((o) => o.label).join(' | ')}]`);
      }
    }
    throw new Error('the stack did not settle');
  }

  /** Answers a dialog/prompt by picking options whose label matches, in order. */
  async choose(...ms: Matcher[]): Promise<void> {
    const d = await this.decision();
    const ids = ms.map((m) => {
      const o = d.options.find((x) => !x.disabled && matches(m, x));
      if (!o) throw new Error(`no option matching ${String(m)} in ${d.kind} "${d.prompt.slice(0, 100)}": [${d.options.map((x) => x.label).join(' | ')}]`);
      return o.id;
    });
    await this.answer(d, { selectedOptionIds: ids });
  }

  /** Passes priority until the human is asked something else, or `until` holds at priority. */
  async passTo(until: (s: Scenario, d: DecisionRequest) => boolean, max = 80): Promise<DecisionRequest> {
    for (let i = 0; i < max; i++) {
      const d = await this.decision();
      if (until(this, d)) return d;
      if (d.kind === 'priority') await this.answer(d, { selectedOptionIds: ['button:ok'] });
      else if (d.kind === 'choose_blockers' || d.kind === 'choose_attackers') await this.answer(d, { selectedOptionIds: ['button:ok'] });
      else throw new Error(`unexpected ${d.interaction}:${d.kind} "${d.prompt.slice(0, 120)}"`);
    }
    throw new Error('condition not reached');
  }

  player(who: 'human' | 'ai') {
    return this.state.players.find((p) => p.id === (who === 'human' ? this.humanId : this.aiId))!;
  }

  card(who: 'human' | 'ai', name: string, zone: 'battlefield' | 'graveyard' | 'exile' | 'hand' = 'battlefield'): CardInstanceView | undefined {
    const p = this.player(who);
    return (zone === 'hand' ? (p.hand ?? []) : p[zone]).find((c) => c.name === name);
  }

  dispose(): Promise<unknown> {
    for (const off of this.offs) off();
    return this.completed ? Promise.resolve() : this.client.cancelGame(this.gameId).catch(() => undefined);
  }
}

/** Builds Forge's game-state text. Unlisted zones are emptied by Forge. */
export function setup(lines: Record<string, string | number>): string {
  const base: Record<string, string | number> = {
    turn: 3,
    activeplayer: 'human',
    activephase: 'MAIN1',
    humanlife: 20,
    ailife: 20,
    humanlibrary: Array(10).fill('Island').join(';'),
    ailibrary: Array(10).fill('Swamp').join(';'),
  };
  return Object.entries({ ...base, ...lines })
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}
