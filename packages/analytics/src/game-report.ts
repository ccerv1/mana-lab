import type { GameEvent, GameLog } from '@mana-lab/domain';

/**
 * Facts about one game, derived only from its recorded engine events and snapshots (spec 14.3:
 * describe what happened, never guess the AI's reasons). Used by the replay viewer to show why a
 * game was won or lost, and to reconcile per-card statistics with the event log.
 */

export interface CardCounts {
  drawn: number;
  openingHand: number;
  cast: number;
  landsPlayed: number;
}

const name = (e: GameEvent) => (typeof e.payload.cardName === 'string' ? e.payload.cardName : null);

/**
 * Per-card counts for one player from a recorded log, with the same definitions as the engine's
 * card telemetry: the opening hand is the hand when the first turn begins; "drawn" includes it and
 * every library-to-hand move after that; casts are spells (not abilities) the player cast.
 */
export function cardCountsFromLog(log: GameLog, playerId: string): Record<string, CardCounts> {
  const out: Record<string, CardCounts> = {};
  const get = (card: string) => (out[card] ??= { drawn: 0, openingHand: 0, cast: 0, landsPlayed: 0 });
  const firstTurn = log.events.find((e) => e.type === 'turn_started');
  if (!firstTurn) return out;
  const opening = log.snapshots.find((s) => s.afterSequence >= firstTurn.sequence);
  for (const c of opening?.state.players.find((p) => p.id === playerId)?.hand ?? []) {
    if (!c.name) continue;
    get(c.name).openingHand++;
    get(c.name).drawn++;
  }
  for (const e of log.events) {
    if (e.sequence <= firstTurn.sequence) continue;
    const card = name(e);
    if (!card || e.playerId !== playerId) continue;
    if (e.type === 'card_drawn') get(card).drawn++;
    else if (e.type === 'spell_cast') get(card).cast++;
    else if (e.type === 'land_played') get(card).landsPlayed++;
  }
  return out;
}

export interface LifePoint {
  sequence: number;
  turn: number;
  life: Record<string, number>;
}

export interface KeyMoment {
  sequence: number;
  turn: number;
  playerId: string;
  /** Life change for that player (negative = lost). */
  change: number;
  /** Cards that dealt the damage at that moment, when the events say so. */
  sources: string[];
}

export interface GameReport {
  turns: number;
  firstPlayerId: string | null;
  /** Life after every change, starting with each player's life when the game began. */
  life: LifePoint[];
  /** Damage each player took, by source card (largest first). */
  damageTaken: Record<string, Array<{ source: string; amount: number }>>;
  spellsCast: Record<string, number>;
  landsPlayed: Record<string, number>;
  cardsDrawn: Record<string, number>;
  mulligans: Record<string, number>;
  /** The largest single life swings (turn by turn), largest first. */
  keyMoments: KeyMoment[];
  /** The result line(s) Forge reported. */
  result: string | null;
}

export function gameReport(log: GameLog, playerIds: readonly string[], startingLife = 20): GameReport {
  // Starting life: before the player's first life change, else as first seen, else the default.
  const initial = (pid: string) => {
    const first = log.events.find((e) => e.type === 'life_changed' && e.playerId === pid);
    if (first && typeof first.payload.oldLife === 'number') return first.payload.oldLife;
    return log.snapshots[0]?.state.players.find((p) => p.id === pid)?.life ?? startingLife;
  };
  const life: Record<string, number> = Object.fromEntries(playerIds.map((p) => [p, initial(p)]));
  const points: LifePoint[] = [{ sequence: 0, turn: 0, life: { ...life } }];
  const damageTaken: Record<string, Map<string, number>> = Object.fromEntries(playerIds.map((p) => [p, new Map<string, number>()]));
  const count = () => Object.fromEntries(playerIds.map((p) => [p, 0])) as Record<string, number>;
  const spellsCast = count();
  const landsPlayed = count();
  const cardsDrawn = count();
  const mulligans = count();
  const changes: KeyMoment[] = [];
  let recentSources: Array<{ seq: number; target: string; source: string }> = [];
  let firstPlayerId: string | null = null;
  let result: string | null = null;
  let turns = 0;

  for (const e of log.events) {
    turns = Math.max(turns, e.turn);
    const p = e.payload;
    switch (e.type) {
      case 'game_started':
        firstPlayerId = e.playerId ?? null;
        break;
      case 'turn_started':
        if (!firstPlayerId) firstPlayerId = e.playerId ?? null;
        break;
      case 'spell_cast':
        if (e.playerId && e.playerId in spellsCast) spellsCast[e.playerId]!++;
        break;
      case 'land_played':
        if (e.playerId && e.playerId in landsPlayed) landsPlayed[e.playerId]!++;
        break;
      case 'card_drawn':
        if (e.playerId && e.playerId in cardsDrawn) cardsDrawn[e.playerId]!++;
        break;
      case 'mulligan_taken':
        if (e.playerId && e.playerId in mulligans) mulligans[e.playerId]!++;
        break;
      case 'damage_dealt': {
        const target = e.targetIds?.[0];
        const amount = typeof p.amount === 'number' ? p.amount : 0;
        if (target && target in damageTaken && amount > 0) {
          const source = name(e) ?? 'unknown source';
          const m = damageTaken[target]!;
          m.set(source, (m.get(source) ?? 0) + amount);
          recentSources.push({ seq: e.sequence, target, source });
        }
        break;
      }
      case 'life_changed': {
        if (!e.playerId || typeof p.newLife !== 'number') break;
        const old = typeof p.oldLife === 'number' ? p.oldLife : (life[e.playerId] ?? startingLife);
        life[e.playerId] = p.newLife;
        points.push({ sequence: e.sequence, turn: e.turn, life: { ...life } });
        recentSources = recentSources.filter((r) => e.sequence - r.seq < 30);
        changes.push({
          sequence: e.sequence,
          turn: e.turn,
          playerId: e.playerId,
          change: p.newLife - old,
          sources: [...new Set(recentSources.filter((r) => r.target === e.playerId).map((r) => r.source))],
        });
        break;
      }
      case 'game_completed':
        result = Array.isArray(p.summary) && p.summary.length ? (p.summary as string[]).join(' ') : typeof p.winner === 'string' ? `${p.winner} won` : null;
        break;
      default:
        break;
    }
  }

  // Merge changes for the same player within a turn into one swing.
  const swings = new Map<string, KeyMoment>();
  for (const c of changes) {
    const k = `${c.turn}|${c.playerId}`;
    const cur = swings.get(k);
    if (cur) {
      cur.change += c.change;
      cur.sources = [...new Set([...cur.sources, ...c.sources])];
    } else swings.set(k, { ...c, sources: [...c.sources] });
  }
  return {
    turns,
    firstPlayerId,
    life: points,
    damageTaken: Object.fromEntries(
      Object.entries(damageTaken).map(([pid, m]) => [pid, [...m.entries()].map(([source, amount]) => ({ source, amount })).sort((a, b) => b.amount - a.amount)]),
    ),
    spellsCast,
    landsPlayed,
    cardsDrawn,
    mulligans,
    keyMoments: [...swings.values()].filter((m) => m.change !== 0).sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, 6),
    result,
  };
}

/** A plain-text game log for export (spec 15.1), from engine events only. */
export function readableLog(
  events: readonly GameEvent[],
  format: (e: GameEvent) => { text: string; turn: number; kind: string } | null,
): string {
  const lines: string[] = [];
  for (const e of events) {
    const l = format(e);
    if (!l) continue;
    lines.push(l.kind === 'turn' ? `\n${l.text}` : `  ${l.text}`);
  }
  return `${lines.join('\n').trim()}\n`;
}
