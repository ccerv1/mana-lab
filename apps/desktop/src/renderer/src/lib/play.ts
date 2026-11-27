import type { CardInstanceView, DecisionOption, DecisionRequest, GameEvent, GameState } from '@mana-lab/domain';
import { create } from 'zustand';
import type { PlayEvent, PlaySnapshot } from '../../../shared/api';
import { api } from './api';

interface PlayStore {
  snapshot: PlaySnapshot | null;
  loaded: boolean;
  /** Names of card instances seen so far (for the log), filled only from what Forge showed us. */
  names: Record<string, string>;
  /** Decision currently being answered (prevents double submission). */
  submitting: string | null;
  error: string | null;
  apply(e: PlayEvent): void;
  load(): Promise<void>;
  setSubmitting(id: string | null): void;
  setError(e: string | null): void;
}

function collectNames(state: GameState | null, into: Record<string, string>): Record<string, string> {
  if (!state) return into;
  const out = { ...into };
  const add = (c: CardInstanceView) => {
    if (c.visible && c.name) out[c.instanceId] = c.name;
  };
  for (const p of state.players) {
    for (const zone of [p.battlefield, p.graveyard, p.exile, p.command, p.hand ?? [], p.revealedHand ?? []]) zone.forEach(add);
  }
  return out;
}

const MAX_EVENTS = 600;

/** The live game as the main process relays it. Nothing here is computed from the rules. */
export const usePlay = create<PlayStore>((set, get) => ({
  snapshot: null,
  loaded: false,
  names: {},
  submitting: null,
  error: null,
  apply(e) {
    const s = get().snapshot;
    switch (e.type) {
      case 'play.started':
        set({ snapshot: e.snapshot, names: {}, submitting: null, error: null });
        return;
      case 'play.closed':
        if (s?.gameId === e.gameId) set({ snapshot: null, submitting: null });
        return;
    }
    if (!s || s.gameId !== e.gameId) return;
    switch (e.type) {
      case 'play.state':
        set({ snapshot: { ...s, state: e.state }, names: collectNames(e.state, get().names) });
        break;
      case 'play.decision':
        set({ snapshot: { ...s, decision: e.decision }, submitting: null });
        break;
      case 'play.events': {
        const names = { ...get().names };
        for (const ev of e.events) {
          const n = ev.payload.cardName;
          if (ev.sourceCardInstanceId && typeof n === 'string') names[ev.sourceCardInstanceId] = n;
        }
        set({ snapshot: { ...s, events: [...s.events, ...e.events].slice(-MAX_EVENTS) }, names });
        break;
      }
      case 'play.message':
        set({ snapshot: { ...s, messages: [...s.messages.slice(-49), e.message] } });
        break;
      case 'play.reveal':
        set({ snapshot: { ...s, reveals: [...s.reveals.slice(-19), e.reveal] } });
        break;
      case 'play.completed':
        set({ snapshot: { ...s, completed: e.completed, decision: null }, submitting: null });
        break;
      case 'play.failed':
        set({ snapshot: { ...s, error: e.error, decision: null }, submitting: null });
        break;
    }
  },
  async load() {
    const snapshot = await api.play.snapshot();
    set({ snapshot, loaded: true, names: collectNames(snapshot?.state ?? null, {}) });
  },
  setSubmitting(id) {
    set({ submitting: id });
  },
  setError(error) {
    set({ error });
  },
}));

/** Answers the open decision. Forge validates every answer; errors are shown, not hidden. */
export async function answer(decision: DecisionRequest, patch: Omit<Parameters<typeof api.play.submit>[0], 'decisionId' | 'stateRevision'>): Promise<void> {
  const store = usePlay.getState();
  if (store.submitting === decision.decisionId) return;
  store.setSubmitting(decision.decisionId);
  try {
    await api.play.submit({ decisionId: decision.decisionId, stateRevision: decision.stateRevision, ...patch });
  } catch (e) {
    const msg = (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    // A superseded decision is normal (Forge moved on); anything else is shown to the player.
    if (!/stale|superseded|already answered|not pending/i.test(msg)) store.setError(msg);
    if (usePlay.getState().submitting === decision.decisionId) store.setSubmitting(null);
  }
}

/** Dialog kinds the battlefield can answer; anything else is shown as unsupported, never guessed. */
export const DIALOG_KINDS = new Set(['choose_cards', 'choose_option', 'order_items', 'choose_number', 'confirm', 'input_text', 'assign_damage']);

/** Prompts are generic (Forge's buttons plus the clickable objects it lists); dialogs need a control. */
export function isSupportedDecision(d: Pick<DecisionRequest, 'interaction' | 'kind'>): boolean {
  return d.interaction === 'prompt' || DIALOG_KINDS.has(d.kind);
}

export const click = (decision: DecisionRequest, optionId: string) => answer(decision, { selectedOptionIds: [optionId] });

/** Options of a prompt, indexed for the board: which card/player/stack item is clickable and why. */
export interface OfferedOptions {
  byId: Map<string, DecisionOption>;
  byCard: Map<string, DecisionOption>;
  byPlayer: Map<string, DecisionOption>;
  byStack: Map<string, DecisionOption>;
  chosen: Set<string>;
  buttons: DecisionOption[];
  mana: DecisionOption[];
}

export function offeredOptions(d: DecisionRequest | null): OfferedOptions {
  const o: OfferedOptions = { byId: new Map(), byCard: new Map(), byPlayer: new Map(), byStack: new Map(), chosen: new Set(), buttons: [], mana: [] };
  if (!d) return o;
  if (Array.isArray(d.metadata.chosenIds)) for (const id of d.metadata.chosenIds as string[]) o.chosen.add(id);
  for (const opt of d.options) {
    o.byId.set(opt.id, opt);
    if (d.interaction !== 'prompt') {
      if (opt.cardInstanceId) o.byCard.set(opt.cardInstanceId, opt);
      continue;
    }
    if (opt.id.startsWith('button:')) o.buttons.push(opt);
    else if (opt.id.startsWith('mana:')) o.mana.push(opt);
    else if (opt.id.startsWith('card:')) o.byCard.set(opt.id.slice(5), opt);
    else if (opt.id.startsWith('player:')) o.byPlayer.set(opt.id.slice(7), opt);
    else if (opt.id.startsWith('stack:')) o.byStack.set(opt.id.slice(6), opt);
  }
  return o;
}

export const STEP_LABELS: Array<{ step: string; label: string; forge: string }> = [
  { step: 'untap', label: 'Untap', forge: 'UNTAP' },
  { step: 'upkeep', label: 'Upkeep', forge: 'UPKEEP' },
  { step: 'draw', label: 'Draw', forge: 'DRAW' },
  { step: 'main1', label: 'Main 1', forge: 'MAIN1' },
  { step: 'beginning_of_combat', label: 'Combat', forge: 'COMBAT_BEGIN' },
  { step: 'declare_attackers', label: 'Attackers', forge: 'COMBAT_DECLARE_ATTACKERS' },
  { step: 'declare_blockers', label: 'Blockers', forge: 'COMBAT_DECLARE_BLOCKERS' },
  { step: 'combat_damage', label: 'Damage', forge: 'COMBAT_DAMAGE' },
  { step: 'end_of_combat', label: 'End combat', forge: 'COMBAT_END' },
  { step: 'main2', label: 'Main 2', forge: 'MAIN2' },
  { step: 'end', label: 'End', forge: 'END_OF_TURN' },
  { step: 'cleanup', label: 'Cleanup', forge: 'CLEANUP' },
];

/** The bridge reports both main phases as step "main"; the phase tells them apart. */
export function currentStepKey(state: GameState | null): string | null {
  if (!state?.step) return null;
  if (state.step === 'main') return state.phase === 'postcombat_main' ? 'main2' : 'main1';
  if (state.step === 'first_strike_damage') return 'combat_damage';
  return state.step;
}

const LOSS_REASONS: Record<string, string> = {
  AllOpponentsLost: 'the opponent lost',
  AllOpposingTeamsLost: 'the opponent lost',
  Draw: 'draw',
  WinsGameSpellEffect: 'won by a card effect',
  LifeReachedZero: 'life reached 0',
  Milled: 'tried to draw from an empty library',
  Poisoned: 'received ten poison counters',
  Conceded: 'conceded',
  SpellEffect: 'lost to a card effect',
  OpponentWon: 'the opponent won',
  CommanderDamage: 'commander damage',
  IntentionalDraw: 'agreed to a draw',
};
export const lossReasonText = (r: string | null) => (r ? (LOSS_REASONS[r] ?? r) : null);

export interface LogLine {
  sequence: number;
  turn: number;
  text: string;
  kind: 'turn' | 'normal' | 'minor' | 'combat' | 'result';
  playerId?: string | undefined;
}

/** Readable log lines derived only from engine events (spec 15.3), never guessed. */
export function formatEvent(e: GameEvent, playerName: (id: string | null | undefined) => string, cardName: (id: string | null | undefined) => string): LogLine | null {
  const p = e.payload as Record<string, unknown>;
  const who = playerName(e.playerId);
  // "You play", "Forge AI plays"
  const v = (third: string, second: string) => (who === 'You' ? second : third);
  const card = typeof p.cardName === 'string' ? p.cardName : e.sourceCardInstanceId ? cardName(e.sourceCardInstanceId) : 'a card';
  const base = { sequence: e.sequence, turn: e.turn, playerId: e.playerId };
  const target = (id: string | null | undefined) => (!id ? 'something' : id.startsWith('p') ? playerName(id) : cardName(id));
  switch (e.type) {
    case 'game_started':
      return { ...base, kind: 'turn', text: `Game started. ${who} ${v('plays', 'play')} first.` };
    case 'turn_started':
      return { ...base, kind: 'turn', text: `Turn ${String(p.turn ?? e.turn)} · ${who}` };
    case 'card_drawn':
      return { ...base, kind: 'minor', text: `${who} ${v('draws', 'draw')} ${typeof p.cardName === 'string' ? p.cardName : 'a card'}` };
    case 'land_played':
      return { ...base, kind: 'normal', text: `${who} ${v('plays', 'play')} ${card}` };
    case 'spell_cast': {
      const t = typeof p.targetDescription === 'string' && p.targetDescription ? ` → ${p.targetDescription}` : '';
      return { ...base, kind: 'normal', text: `${who} ${v('casts', 'cast')} ${card}${t}` };
    }
    case 'ability_activated':
      return { ...base, kind: 'normal', text: `${who} ${v('activates', 'activate')} ${typeof p.description === 'string' && p.description ? p.description : card}` };
    case 'ability_triggered':
      return { ...base, kind: 'normal', text: `Trigger: ${typeof p.description === 'string' && p.description ? p.description : card}` };
    case 'spell_resolved':
      return { ...base, kind: 'minor', text: `${card} resolves` };
    case 'spell_fizzled':
      return { ...base, kind: 'normal', text: `${card} fizzles (its targets are no longer legal)` };
    case 'zone_changed': {
      const from = String(p.from ?? '?');
      const to = String(p.to ?? '?');
      if (from === 'hand' && to === 'stack') return null;
      if (from === 'stack') return to === 'graveyard' && e.sourceCardInstanceId ? { ...base, kind: 'minor', text: `${card} goes to the graveyard` } : null;
      if (from === 'library' && to === 'battlefield') return { ...base, kind: 'normal', text: `${card} enters the battlefield from the library` };
      // A land play is already reported by land_played.
      return { ...base, kind: from === 'hand' && to === 'battlefield' ? 'minor' : 'normal', text: `${card}: ${from} → ${to}` };
    }
    case 'card_discarded_or_moved':
      return { ...base, kind: 'normal', text: `${who} ${v('discards', 'discard')} ${card}` };
    case 'attackers_declared': {
      const attacks = (p.attacks as Array<{ attackerId: string; defenderId: string }> | undefined) ?? [];
      if (!attacks.length) return null;
      return { ...base, kind: 'combat', text: `${who} ${v('attacks', 'attack')} with ${attacks.map((a) => cardName(a.attackerId)).join(', ')}` };
    }
    case 'blockers_declared': {
      const blocks = (p.blocks as Array<{ attackerId: string; blockerId: string }> | undefined) ?? [];
      if (!blocks.length) return { ...base, kind: 'combat', text: `${who} ${v('does', 'do')} not block` };
      return { ...base, kind: 'combat', text: `${who} ${v('blocks', 'block')}: ${blocks.map((b) => `${cardName(b.blockerId)} blocks ${cardName(b.attackerId)}`).join('; ')}` };
    }
    case 'damage_dealt':
      return { ...base, kind: 'combat', text: `${card} deals ${String(p.amount)} damage to ${target(e.targetIds?.[0])}${p.combat ? ' (combat)' : ''}` };
    case 'life_changed':
      return { ...base, kind: 'normal', text: `${who}: ${String(p.oldLife)} → ${String(p.newLife)} life` };
    case 'permanent_tapped':
      return { ...base, kind: 'minor', text: `${card} ${p.tapped ? 'becomes tapped' : 'untaps'}` };
    case 'mulligan_taken':
      return { ...base, kind: 'normal', text: `${who} ${v('takes', 'take')} a mulligan` };
    case 'counters_changed':
      return { ...base, kind: 'normal', text: `${cardName(e.sourceCardInstanceId)}: ${String(p.counter ?? 'counter')} counters ${String(p.oldValue)} → ${String(p.newValue)}` };
    case 'attachment_changed':
      return { ...base, kind: 'minor', text: `${cardName(e.sourceCardInstanceId)} ${p.to ? `is attached to ${target(p.to as string)}` : 'becomes unattached'}` };
    case 'card_sacrificed':
      return { ...base, kind: 'normal', text: `${card} is sacrificed` };
    case 'library_shuffled':
      return { ...base, kind: 'minor', text: `${who} ${v('shuffles', 'shuffle')} ${who === 'You' ? 'your' : 'their'} library` };
    case 'game_completed': {
      const lines = Array.isArray(p.summary) ? (p.summary as string[]).join(' ') : '';
      return { ...base, kind: 'result', text: lines || `Game over${p.winner ? `: ${String(p.winner)} wins` : ''}` };
    }
    case 'phase_changed':
      return null;
    default:
      return { ...base, kind: 'minor', text: e.type };
  }
}
