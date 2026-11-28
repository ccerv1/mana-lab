/**
 * A seeded "random legal" human player for integration tests. It answers every decision using only
 * the options Forge offered (never inventing ids), so a full game exercises the decision protocol
 * the way a person clicking in the UI would. It knows nothing about Magic rules: Forge accepts or
 * rejects each click.
 */
import type { DecisionRequest, DecisionResponse } from '@mana-lab/domain';

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class UnsupportedDecisionError extends Error {}

export interface RobotStats {
  decisions: number;
  kinds: Record<string, number>;
  forgeInputs: Record<string, number>;
  rejected: number;
  actionsTaken: number;
  loopsBroken?: number;
}

/** Chooses responses; `answer` returns null when the decision should be left alone. */
export class RobotPlayer {
  readonly stats: RobotStats = { decisions: 0, kinds: {}, forgeInputs: {}, rejected: 0, actionsTaken: 0 };
  private readonly rng: () => number;
  private actionsThisTurn = 0;
  private turn = -1;
  private lastPrompt = '';
  private repeats = 0;

  constructor(seed: number) {
    this.rng = mulberry32(seed);
  }

  private pick<T>(xs: readonly T[]): T | undefined {
    return xs.length ? xs[Math.floor(this.rng() * xs.length)] : undefined;
  }

  answer(d: DecisionRequest, turn: number): DecisionResponse {
    if (turn !== this.turn) {
      this.turn = turn;
      this.actionsThisTurn = 0;
    }
    this.stats.decisions++;
    this.stats.kinds[`${d.interaction}:${d.kind}`] = (this.stats.kinds[`${d.interaction}:${d.kind}`] ?? 0) + 1;
    const forgeInput = typeof d.metadata.forgeInput === 'string' ? d.metadata.forgeInput : null;
    if (forgeInput) this.stats.forgeInputs[forgeInput] = (this.stats.forgeInputs[forgeInput] ?? 0) + 1;
    if (d.metadata.previousActionRejected) this.stats.rejected++;
    const base = { decisionId: d.decisionId, stateRevision: d.stateRevision };
    const enabled = d.options.filter((o) => !o.disabled);
    const ok = enabled.find((o) => o.id === 'button:ok');
    const cancel = enabled.find((o) => o.id === 'button:cancel');
    const cards = enabled.filter((o) => o.id.startsWith('card:'));
    const click = (id: string): DecisionResponse => ({ ...base, selectedOptionIds: [id] });
    const okOr = (fallback?: string): DecisionResponse => click(ok?.id ?? fallback ?? cancel?.id ?? enabled[0]?.id ?? 'button:ok');

    // Guard against loops (e.g. toggling one selection forever): vary the answer when the same
    // prompt keeps coming back.
    const sig = `${d.kind}|${d.prompt}|${d.options.map((o) => o.id).join(',')}`;
    this.repeats = sig === this.lastPrompt ? this.repeats + 1 : 0;
    this.lastPrompt = sig;
    if (this.repeats > 25) {
      this.stats.loopsBroken = (this.stats.loopsBroken ?? 0) + 1;
      const pick = this.pick(enabled);
      if (pick) return click(pick.id);
    }

    if (d.interaction === 'prompt') {
      const chosen = Array.isArray(d.metadata.chosenIds) ? (d.metadata.chosenIds as string[]) : [];
      switch (d.kind) {
        case 'mulligan':
        case 'confirm':
          return okOr();
        case 'priority': {
          // Take a few actions per turn (play a land, cast or activate something Forge marks as
          // actionable); otherwise pass. Rejected clicks just produce a fresh decision.
          // Forge describes what a click would do ("Play land: Island"); plain names are not actionable.
          const actionable = cards.filter((o) => o.label.includes(':'));
          if (actionable.length && this.actionsThisTurn < 6 && !d.metadata.previousActionRejected && this.rng() < 0.75) {
            this.actionsThisTurn++;
            this.stats.actionsTaken++;
            return click(this.pick(actionable)!.id);
          }
          return okOr();
        }
        case 'pay_cost':
          if (ok) return click(ok.id); // Forge's automatic payment
          if (cards.length && this.rng() < 0.8) return click(this.pick(cards)!.id);
          return okOr();
        case 'choose_targets': {
          const targets = enabled.filter((o) => !o.id.startsWith('button:') && !chosen.includes(o.id.split(':')[1] ?? ''));
          if (chosen.length > 0 && ok) return click(ok.id);
          if (targets.length) return click(this.pick(targets)!.id);
          return okOr();
        }
        case 'choose_attackers': {
          const attackers = cards.filter(() => this.rng() < 0.6).map((o) => o.id);
          return { ...base, selectedOptionIds: [...attackers, ok?.id ?? 'button:ok'] };
        }
        case 'choose_blockers': {
          // Sometimes block: click an attacker, then a potential blocker, then confirm. Forge
          // refuses illegal blocks and asks again.
          const attackers = cards.filter((o) => o.label.startsWith('Select attacker'));
          const blockers = cards.filter((o) => !o.label.startsWith('Select attacker'));
          if (attackers.length && blockers.length && !d.metadata.previousActionRejected && this.rng() < 0.5) {
            return { ...base, selectedOptionIds: [this.pick(attackers)!.id, this.pick(blockers)!.id, ok?.id ?? 'button:ok'] };
          }
          return okOr();
        }
        case 'choose_cards': {
          const min = typeof d.metadata.selectionMin === 'number' ? d.metadata.selectionMin : 0;
          const unchosen = cards.filter((o) => !chosen.includes(o.cardInstanceId ?? ''));
          if (chosen.length < min && unchosen.length) return click(this.pick(unchosen)!.id);
          return okOr(unchosen[0]?.id);
        }
        case 'choose_option':
          return okOr();
        default:
          throw new UnsupportedDecisionError(`unsupported prompt decision ${d.kind} (${forgeInput ?? 'unknown input'})`);
      }
    }

    // Blocking dialogs.
    switch (d.kind) {
      case 'choose_cards':
      case 'choose_option': {
        const min = d.minSelections ?? 1;
        const max = d.maxSelections ?? 1;
        const want = Math.min(enabled.length, Math.max(min, Math.min(1, max)));
        const pool = [...enabled];
        const out: string[] = [];
        while (out.length < want && pool.length) out.push(pool.splice(Math.floor(this.rng() * pool.length), 1)[0]!.id);
        return { ...base, selectedOptionIds: out };
      }
      case 'order_items':
        return { ...base, selectedOptionIds: d.options.map((o) => o.id) };
      case 'choose_number': {
        // X costs come with an effectively unbounded maximum; pick small values like a person would.
        const lo = d.minValue ?? 0;
        const hi = Math.min(d.maxValue ?? lo, lo + 4);
        return { ...base, numberValue: lo + Math.floor(this.rng() * (hi - lo + 1)) };
      }
      case 'confirm':
        return { ...base, confirmed: this.rng() < 0.7 };
      case 'input_text':
        return { ...base, textValue: 'Mana Lab' };
      case 'assign_damage': {
        if (d.options.some((o) => o.id === 'auto')) return { ...base, selectedOptionIds: ['auto'] };
        const amount = typeof d.metadata.amount === 'number' ? d.metadata.amount : 0;
        const first = enabled[0];
        return { ...base, assignments: first ? { [first.id]: amount } : {} };
      }
      default:
        throw new UnsupportedDecisionError(`unsupported dialog decision ${d.kind} (${forgeInput ?? 'unknown'})`);
    }
  }
}
