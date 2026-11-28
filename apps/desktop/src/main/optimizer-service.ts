import { EventEmitter } from 'node:events';
import { cardPerformance, checkDeckRules, weightedDifferenceInterval, type DeckCardInfo, type DeckRules } from '@mana-lab/analytics';
import type { OptimizationRow, OptimizerCardRow, Store } from '@mana-lab/database';
import {
  EMPTY_OPTIMIZATION_STATE,
  OptimizationConfigSchema,
  parseDck,
  type DeckList,
  type DeckValidation,
  type OptimizationConfig,
  type OptimizationState,
} from '@mana-lab/domain';
import {
  budgetProblems,
  compareObjective,
  deckKey,
  evaluateObjective,
  generateSubstitutions,
  mergeRecords,
  seedOffset,
  type CardSignal,
  type ObjectiveValue,
  type OpponentRecord,
  type PoolCard,
  type Substitution,
} from '@mana-lab/optimizer';
import type { OptimizationProgress, OptimizationStatus } from '../shared/optimizer.js';
import type { ExperimentScheduler } from './experiment-scheduler.js';

export interface OptimizerDeps {
  store: Store;
  scheduler: ExperimentScheduler;
  /** Forge's verdict on a deck version (decks.validate on the utility engine). */
  validate: (versionId: string) => Promise<DeckValidation>;
  settings: () => { batchSize: number; deckRules: DeckRules };
}

interface ActiveRun {
  id: string;
  cancelled: boolean;
  interrupted: boolean;
  experimentId: string | null;
  phase: string;
  recordedBefore: number;
  progress: OptimizationProgress;
  done: Promise<OptimizationStatus>;
}

const BASICS: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };

type Entry = DeckList['main'][number];
const lowerName = (x: string) => x.toLowerCase();

/** Takes `n` copies of a card out of a zone, last lines first; returns them with their printings. */
function takeCopies(zone: Entry[], name: string, n: number, where: string): Entry[] {
  const have = zone.filter((e) => lowerName(e.name) === lowerName(name)).reduce((t, e) => t + e.quantity, 0);
  if (have < n) throw new Error(have === 0 ? `${name} is not in the ${where}` : `The ${where} has fewer than ${n} ${name}`);
  const taken: Entry[] = [];
  let left = n;
  for (let i = zone.length - 1; i >= 0 && left > 0; i--) {
    const e = zone[i]!;
    if (lowerName(e.name) !== lowerName(name)) continue;
    const take = Math.min(e.quantity, left);
    e.quantity -= take;
    left -= take;
    taken.push({ ...e, quantity: take });
  }
  return taken;
}

/** Puts copies into a zone, merging with a line of the same card and printing. */
function putCopies(zone: Entry[], copies: readonly Entry[]): void {
  for (const c of copies) {
    const same = zone.find((e) => lowerName(e.name) === lowerName(c.name) && e.setCode === c.setCode && e.collectorNumber === c.collectorNumber);
    if (same) same.quantity += c.quantity;
    else zone.push({ ...c });
  }
}

/**
 * Applies a substitution to a full deck list. A plain change takes `copies` copies out of the main
 * deck (last lines first) and adds as many to the last line of the added card (any printing) or a
 * new line. A sideboard swap moves the added copies, with their printings, from the sideboard into
 * the main deck and the removed copies into the sideboard.
 */
export function applyToList(list: DeckList, s: Substitution): DeckList {
  const n = s.copies ?? 1;
  const main = list.main.map((e) => ({ ...e }));
  const sideboard = list.sideboard.map((e) => ({ ...e }));
  const removed = takeCopies(main, s.remove, n, 'main deck');
  if (s.fromSideboard) {
    putCopies(main, takeCopies(sideboard, s.add, n, 'sideboard'));
    putCopies(sideboard, removed);
  } else {
    let add = -1;
    for (let i = main.length - 1; i >= 0; i--) if (lowerName(main[i]!.name) === lowerName(s.add)) { add = i; break; }
    if (add >= 0) main[add]!.quantity += n;
    else main.push({ name: s.add, quantity: n });
  }
  return { ...list, main: main.filter((e) => e.quantity > 0), sideboard: sideboard.filter((e) => e.quantity > 0) };
}

export function mainEntries(list: DeckList): Array<{ name: string; quantity: number }> {
  const out = new Map<string, { name: string; quantity: number }>();
  for (const e of list.main) {
    const cur = out.get(e.name.toLowerCase()) ?? { name: e.name, quantity: 0 };
    cur.quantity += e.quantity;
    out.set(e.name.toLowerCase(), cur);
  }
  return [...out.values()];
}

export function describeChanges(changes: readonly Substitution[]): string {
  return changes.map((c) => `−${c.copies ?? 1} ${c.remove}, +${c.copies ?? 1} ${c.add}${c.fromSideboard ? ' (swapped with the sideboard)' : ''}`).join('; ');
}

/** The settings that decide which substitutions are possible. */
export type ProposalSettings = Pick<OptimizationConfig, 'constraints' | 'collection' | 'basicLandsUnlimited'>;

function availableCopies(c: OptimizerCardRow, cfg: ProposalSettings): number {
  if (cfg.collection === 'any' || (c.isBasicLand && cfg.basicLandsUnlimited)) return Number.POSITIVE_INFINITY;
  return cfg.collection === 'owned' ? c.owned : Math.max(0, c.owned - c.neededElsewhere);
}

function toPoolCard(c: OptimizerCardRow, cfg: ProposalSettings): PoolCard {
  return {
    name: c.name,
    manaValue: c.manaValue,
    colors: c.colors,
    colorIdentity: c.colorIdentity,
    isLand: c.isLand,
    isBasicLand: c.isBasicLand,
    isCreature: c.isCreature,
    produces: c.mana.produces,
    conditionalMana: c.mana.conditional,
    tapAbility: c.mana.tapAbility,
    roles: c.roles,
    setCodes: c.setCodes,
    available: availableCopies(c, cfg),
  };
}

function cardInfo(list: DeckList, meta: ReadonlyMap<string, OptimizerCardRow>): DeckCardInfo[] {
  const line = (e: DeckList['main'][number], zone: 'main' | 'sideboard'): DeckCardInfo => {
    const m = meta.get(e.name.toLowerCase());
    return {
      name: e.name,
      quantity: e.quantity,
      zone,
      known: !!m,
      manaValue: m?.manaValue ?? null,
      manaCost: m?.manaCost ?? null,
      typeLine: m?.typeLine ?? null,
      isLand: m?.isLand ?? false,
      isBasicLand: m?.isBasicLand ?? false,
      isCreature: m?.isCreature ?? false,
      mana: m?.mana ?? null,
      roles: m?.roles ?? [],
      copyLimit: m?.copyLimit ?? null,
      setCodes: m?.setCodes ?? [],
    };
  };
  return [...list.main.map((e) => line(e, 'main')), ...list.sideboard.map((e) => line(e, 'sideboard'))];
}

/** Records per deck (as deck A) and opponent (deck B) across experiments. */
export function participantRecords(store: Store, experimentIds: readonly string[]): Map<string, OpponentRecord[]> {
  const out = new Map<string, OpponentRecord[]>();
  for (const id of experimentIds) {
    for (const m of store.experiments.matchupRecords(id)) {
      out.set(m.deckVersionAId, mergeRecords(out.get(m.deckVersionAId) ?? [], [{ opponentId: m.deckVersionBId, wins: m.winsA, decisive: m.decisive }]));
    }
  }
  return out;
}

export function objectiveSpec(cfg: OptimizationConfig) {
  return {
    mode: cfg.objective,
    weights: Object.fromEntries(cfg.opponents.map((o) => [o.versionId, o.weight])),
    minimumWinRate: cfg.minimumWinRate,
  };
}

/** Objective over the optimization opponents (missing opponents count as no games). */
export function scoreOf(records: readonly OpponentRecord[] | undefined, cfg: OptimizationConfig): ObjectiveValue {
  const byId = new Map((records ?? []).map((r) => [r.opponentId, r]));
  return evaluateObjective(
    cfg.opponents.map((o) => byId.get(o.versionId) ?? { opponentId: o.versionId, wins: 0, decisive: 0 }),
    objectiveSpec(cfg),
  );
}

/**
 * Runs deck optimizations (spec 13): a baseline evaluation, rounds of one-copy substitutions
 * screened by successive halving, then an independent validation of the final deck against the
 * baseline on fresh seeds (plus held-out opponents). Every phase is an ordinary experiment run by
 * the scheduler, so its games are persisted, resumable and inspectable like any other.
 */
export class OptimizerService extends EventEmitter<{
  progress: [OptimizationProgress];
  finished: [{ optimizationId: string; status: OptimizationStatus; error: string | null }];
}> {
  private readonly active = new Map<string, ActiveRun>();

  constructor(private readonly deps: OptimizerDeps) {
    super();
    deps.scheduler.on('progress', (p) => {
      for (const run of this.active.values()) {
        if (run.experimentId !== p.experimentId) continue;
        run.progress = { ...run.progress, gamesRecorded: run.recordedBefore + p.recordedGames, gamesPerMinute: p.gamesPerMinute, message: p.message };
        this.emit('progress', run.progress);
      }
    });
  }

  isActive(id: string): boolean {
    return this.active.has(id);
  }

  progress(id: string): OptimizationProgress | null {
    return this.active.get(id)?.progress ?? null;
  }

  /** Checks references and settings; the run starts with {@link run}. */
  create(input: OptimizationConfig): OptimizationRow {
    const cfg = OptimizationConfigSchema.parse(input);
    const { store } = this.deps;
    const baseline = store.decks.getVersion(cfg.baselineVersionId);
    if (!baseline) throw new Error('The deck version to optimize no longer exists');
    const deck = store.decks.getDeck(baseline.deckId);
    if (!deck || deck.kind !== 'user') throw new Error('Only your own decks can be optimized');
    if (baseline.validation && !baseline.validation.valid) throw new Error(`Forge rejects ${deck.name} v${baseline.versionNumber}: ${baseline.validation.problems.join('; ')}`);
    for (const id of [...cfg.opponents.map((o) => o.versionId), ...cfg.holdoutVersionIds]) {
      if (!store.decks.getVersion(id)) throw new Error('An opponent deck version no longer exists');
      if (id === cfg.baselineVersionId) throw new Error('The deck cannot be its own opponent');
    }
    const problems = budgetProblems(cfg.budget);
    if (problems.length > 0) throw new Error(problems.join(' '));
    if (Number(cfg.baseSeed) + 1_000_000_000 > Number.MAX_SAFE_INTEGER) throw new Error('Seed too large');
    return store.optimizations.create(deck.id, cfg, EMPTY_OPTIMIZATION_STATE);
  }

  /** Starts or resumes a run. Resolves with its final status. */
  run(id: string): Promise<OptimizationStatus> {
    const existing = this.active.get(id);
    if (existing) return existing.done;
    const opt = this.deps.store.optimizations.get(id);
    if (!opt) return Promise.reject(new Error('Optimization not found'));
    const run: ActiveRun = {
      id,
      cancelled: false,
      interrupted: false,
      experimentId: null,
      phase: 'Starting',
      recordedBefore: 0,
      progress: { optimizationId: id, status: 'running', phase: 'Starting', experimentId: null, gamesRecorded: this.recorded(id), gamesPerMinute: null, message: null },
      done: Promise.resolve('running'),
    };
    this.active.set(id, run);
    run.done = this.execute(run);
    return run.done;
  }

  cancel(id: string, interrupted = false): void {
    const run = this.active.get(id);
    if (!run) return;
    run.cancelled = true;
    run.interrupted = interrupted;
    if (run.experimentId) this.deps.scheduler.cancel(run.experimentId, interrupted);
  }

  async shutdown(): Promise<void> {
    const pending = [...this.active.values()];
    for (const r of pending) this.cancel(r.id, true);
    await Promise.allSettled(pending.map((r) => r.done));
  }

  /**
   * Saves the validated final deck as a new version of the optimized deck. The note records the
   * changes and the validation result it was based on.
   */
  async saveRecommendation(
    id: string,
    saveVersion: (deckId: string, dckText: string, notes: string) => Promise<{ version: { id: string; versionNumber: number } }>,
  ): Promise<{ versionId: string; versionNumber: number }> {
    const { store } = this.deps;
    const o = store.optimizations.get(id);
    if (!o) throw new Error('Optimization not found');
    const finalId = o.state.finalVersionId;
    if (!finalId) throw new Error('This optimization has no recommendation');
    // The running loop owns the state document until it finishes.
    if (this.active.has(id)) throw new Error('Wait for the optimization to finish');
    const validationId = o.state.validationExperimentId;
    if (!validationId || store.experiments.get(validationId)?.status !== 'completed') throw new Error('Save is available once the independent validation has finished');
    const final = store.decks.getVersion(finalId);
    if (!final) throw new Error('The recommended deck version no longer exists');
    const rec = participantRecords(store, [validationId]);
    const by = (v: string) => new Map((rec.get(v) ?? []).map((r) => [r.opponentId, r]));
    const base = by(o.config.baselineVersionId);
    const cand = by(finalId);
    const d = weightedDifferenceInterval(
      o.config.opponents.map((op) => ({
        weight: op.weight,
        a: { wins: cand.get(op.versionId)?.wins ?? 0, n: cand.get(op.versionId)?.decisive ?? 0 },
        b: { wins: base.get(op.versionId)?.wins ?? 0, n: base.get(op.versionId)?.decisive ?? 0 },
      })),
    );
    const pts = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}`;
    const baselineVersion = store.decks.getVersion(o.config.baselineVersionId);
    const notes =
      `Optimizer recommendation "${o.name}" from v${baselineVersion?.versionNumber ?? '?'}: ${describeChanges(o.state.changes)}. ` +
      `Independent validation: ${pts(d.point)} points (95% CI ${pts(d.low)} to ${pts(d.high)}).`;
    const r = await saveVersion(o.deckId, final.dckText, notes);
    store.optimizations.setState(id, { ...o.state, savedVersionId: r.version.id });
    return { versionId: r.version.id, versionNumber: r.version.versionNumber };
  }

  private recorded(id: string): number {
    return this.deps.store.optimizations.experimentIds(id).reduce((n, e) => n + this.deps.store.experiments.counts(e).gamesRecorded, 0);
  }

  private setPhase(run: ActiveRun, phase: string, experimentId: string | null): void {
    run.phase = phase;
    run.experimentId = experimentId;
    run.recordedBefore = this.recorded(run.id) - (experimentId ? this.deps.store.experiments.counts(experimentId).gamesRecorded : 0);
    run.progress = { ...run.progress, phase, experimentId, gamesRecorded: this.recorded(run.id), message: null };
    this.emit('progress', run.progress);
  }

  private async execute(run: ActiveRun): Promise<OptimizationStatus> {
    const { store } = this.deps;
    let status: OptimizationStatus = 'completed';
    let error: string | null = null;
    try {
      store.optimizations.setStatus(run.id, 'running', { started: true, error: null });
      const opt = store.optimizations.get(run.id)!;
      const cfg = opt.config;
      const state: OptimizationState = structuredClone(opt.state);
      const save = () => store.optimizations.setState(run.id, state);
      const candidateDeckId = opt.candidateDeckId ?? this.createCandidateDeck(opt);
      const opponents = cfg.opponents.map((o) => o.versionId);

      // 1. Baseline: the starting deck against every opponent (card observations + a reference).
      if (!state.baselineExperimentId) {
        state.baselineExperimentId = this.createExperiment(opt, 'Baseline', seedOffset({ kind: 'baseline' }), cfg.budget.baselineGames, [cfg.baselineVersionId], opponents, 'sampled').id;
        save();
      }
      if (!(await this.runPhase(run, state.baselineExperimentId, 'Baseline'))) return (status = this.stopped(run));

      // 2. Rounds of substitutions screened by successive halving.
      state.phase = state.phase === 'baseline' ? 'search' : state.phase;
      save();
      for (;;) {
        let round = state.rounds.at(-1);
        if (!round || round.outcome !== null) {
          if (round && round.outcome !== 'improved') break;
          if (state.rounds.length >= cfg.maxSubstitutions) break;
          this.setPhase(run, `Round ${state.rounds.length + 1}: proposing and validating candidates`, null);
          round = await this.generateRound(opt, state, round?.winnerVersionId ?? cfg.baselineVersionId, candidateDeckId);
          state.rounds.push(round);
          save();
          if (run.cancelled) return (status = this.stopped(run));
        }
        if (round.candidates.length === 0) {
          round.outcome = 'no_candidates';
          save();
          break;
        }
        const stages = cfg.budget.stages;
        for (let s = 0; s < stages.length; s++) {
          let stage = round.stages[s];
          if (!stage) {
            const entrants = round.candidates.filter((c) => c.eliminatedAfterStage === null).map((c) => c.versionId);
            const games = stages[s]!.games;
            const label = `Round ${round.index + 1} · stage ${s + 1} of ${stages.length}`;
            stage = { index: s, games, experimentId: this.createExperiment(opt, label, seedOffset({ kind: 'stage', round: round.index, stage: s }), games, [round.deckVersionId, ...entrants], opponents, 'summary').id };
            round.stages.push(stage);
            save();
          }
          const live = round.candidates.filter((c) => c.eliminatedAfterStage === null).length;
          if (!(await this.runPhase(run, stage.experimentId, `Round ${round.index + 1} · stage ${s + 1} of ${stages.length}: ${live} candidate${live === 1 ? '' : 's'} × ${stage.games} games`))) {
            return (status = this.stopped(run));
          }
          const next = stages[s + 1];
          if (next && !round.stages[s + 1]) {
            const records = participantRecords(store, round.stages.slice(0, s + 1).map((x) => x.experimentId));
            const ranked = round.candidates
              .filter((c) => c.eliminatedAfterStage === null)
              .map((c) => ({ c, v: scoreOf(records.get(c.versionId), cfg) }))
              .sort((a, b) => compareObjective(a.v, b.v) || a.c.versionId.localeCompare(b.c.versionId));
            const keep = new Set(ranked.slice(0, next.candidates).map((x) => x.c.versionId));
            for (const c of round.candidates) if (c.eliminatedAfterStage === null && !keep.has(c.versionId)) c.eliminatedAfterStage = s;
            save();
          }
        }
        // Did the best finalist beat the deck it started from (same seeds, same games)?
        const records = participantRecords(store, round.stages.map((x) => x.experimentId));
        const control = scoreOf(records.get(round.deckVersionId), cfg);
        const best = round.candidates
          .filter((c) => c.eliminatedAfterStage === null)
          .map((c) => ({ c, v: scoreOf(records.get(c.versionId), cfg) }))
          .sort((a, b) => compareObjective(a.v, b.v) || a.c.versionId.localeCompare(b.c.versionId))[0];
        if (best && compareObjective(best.v, control) < 0 && best.v.score > control.score) {
          round.winnerVersionId = best.c.versionId;
          round.outcome = 'improved';
          state.changes.push(best.c.substitution);
          state.finalVersionId = best.c.versionId;
        } else {
          round.outcome = 'plateau';
        }
        save();
      }

      // 3. Independent validation: baseline and final deck on fresh seeds, plus held-out opponents.
      if (state.finalVersionId) {
        state.phase = 'validation';
        if (!state.validationExperimentId) {
          state.validationExperimentId = this.createExperiment(
            opt,
            'Validation',
            seedOffset({ kind: 'validation' }),
            cfg.budget.validationGames,
            [cfg.baselineVersionId, state.finalVersionId],
            [...opponents, ...cfg.holdoutVersionIds],
            'sampled',
          ).id;
        }
        save();
        if (!(await this.runPhase(run, state.validationExperimentId, 'Independent validation'))) return (status = this.stopped(run));
      }
      state.phase = 'done';
      save();
    } catch (e) {
      status = 'failed';
      error = (e as Error).message;
    } finally {
      store.optimizations.setStatus(run.id, status, { completed: status !== 'interrupted', error });
      run.progress = { ...run.progress, status, message: error, gamesRecorded: this.recorded(run.id) };
      this.emit('progress', run.progress);
      this.active.delete(run.id);
      this.emit('finished', { optimizationId: run.id, status, error });
    }
    return status;
  }

  private stopped(run: ActiveRun): OptimizationStatus {
    return run.interrupted ? 'interrupted' : 'cancelled';
  }

  /** Runs (or resumes) one phase's experiment. False when the run was cancelled. */
  private async runPhase(run: ActiveRun, experimentId: string, phase: string): Promise<boolean> {
    if (run.cancelled) return false;
    const exp = this.deps.store.experiments.get(experimentId);
    if (!exp) throw new Error(`${phase}: experiment missing`);
    if (exp.status === 'completed') return true;
    this.setPhase(run, phase, experimentId);
    const status = await this.deps.scheduler.run(experimentId);
    if (status === 'completed') return true;
    if (status === 'cancelled' || status === 'interrupted' || run.cancelled) return false;
    throw new Error(`${phase} did not finish: ${this.deps.store.experiments.get(experimentId)?.error ?? status}`);
  }

  private createCandidateDeck(opt: OptimizationRow): string {
    const deck = this.deps.store.decks.getDeck(opt.deckId)!;
    const d = this.deps.store.decks.createOptimizerDeck(`${deck.name} · optimizer candidates`, `Candidate versions for optimization "${opt.name}".`);
    this.deps.store.optimizations.setCandidateDeck(opt.id, d.id);
    return d.id;
  }

  private createExperiment(opt: OptimizationRow, label: string, offset: number, games: number, decks: string[], opponents: string[], logging: 'summary' | 'sampled') {
    const cfg = opt.config;
    return this.deps.store.experiments.create(
      {
        name: `${opt.name} · ${label}`,
        deckVersionIds: [...new Set([...decks, ...opponents])],
        mode: 'variant_comparison',
        gamesPerMatchup: games,
        startingPlayer: 'alternating',
        baseSeed: String(Number(cfg.baseSeed) + offset),
        ...(cfg.maxTurns ? { maxTurns: cfg.maxTurns } : {}),
        timeoutMs: cfg.timeoutMs,
        workers: cfg.workers,
        logging,
        aiProfileIds: [...cfg.aiProfileIds],
        batchSize: this.deps.settings().batchSize,
      },
      decks.flatMap((a) => opponents.map((b) => ({ deckVersionAId: a, deckVersionBId: b, games }))),
      { optimizationId: opt.id },
    );
  }

  /** Card observations for a deck version from the games it already played as deck A. */
  private signals(experimentIds: readonly string[], versionId: string): Record<string, CardSignal> {
    const { store } = this.deps;
    const results = experimentIds.flatMap((e) =>
      store.experiments
        .matchups(e)
        .filter((m) => m.deckVersionAId === versionId)
        .flatMap((m) => store.experiments.results({ matchupId: m.id })),
    );
    const out: Record<string, CardSignal> = {};
    for (const c of cardPerformance(results, versionId)) {
      out[c.card] = {
        gamesDrawn: c.gamesDrawn,
        gamesNotDrawn: c.games - c.gamesDrawn,
        winRateWhenDrawn: c.winRateWhenDrawn.point,
        winRateWhenNotDrawn: c.winRateWhenNotDrawn.point,
        castConversion: c.castConversion,
        copiesDrawn: c.copiesDrawn,
      };
    }
    return out;
  }

  /**
   * Every substitution the constraints allow from a deck version, in the order they would be tried.
   * Also used for the form's preview (without card observations).
   */
  proposals(deckId: string, cfg: ProposalSettings, deckVersionId: string, signals: Record<string, CardSignal> = {}, exclude: ReadonlySet<string> = new Set()) {
    const { store } = this.deps;
    const version = store.decks.getVersion(deckVersionId);
    if (!version) throw new Error('A deck version of this optimization no longer exists');
    const list = parseDck(version.dckText);
    const main = mainEntries(list);
    const basics = cfg.basicLandsUnlimited ? [...cfg.constraints.allowedColors].map((c) => BASICS[c]).filter((x): x is string => !!x) : [];
    const rows = store.catalog.optimizerCards({
      deckId,
      names: [...main.map((e) => e.name), ...list.sideboard.map((e) => e.name), ...basics],
      owned: cfg.collection !== 'any',
      allCatalog: cfg.collection === 'any',
    });
    if (rows.length === 0) throw new Error('The card catalog is not ready yet; wait for it to finish building and try again');
    const meta = new Map(rows.map((r) => [r.name.toLowerCase(), r]));
    const info = new Map<string, PoolCard>();
    for (const r of rows) {
      const p = toPoolCard(r, cfg);
      info.set(r.name, p);
      info.set(r.name.toLowerCase(), p);
    }
    const pool = rows.filter((r) => availableCopies(r, cfg) > 0).map((r) => info.get(r.name)!);
    const sideboard = mainEntries({ ...list, main: list.sideboard });
    const gen = generateSubstitutions({ deck: main, sideboard, info, pool, constraints: cfg.constraints, signals, exclude });
    return { list, meta, gen, poolSize: pool.length };
  }

  /** What the constraints allow, for the form (no games, no versions created). */
  preview(input: ProposalSettings & { baselineVersionId: string }): { possible: number; poolSize: number; skipped: Record<string, number>; first: Substitution[] } {
    const v = this.deps.store.decks.getVersion(input.baselineVersionId);
    if (!v) throw new Error('Deck version not found');
    const { gen, poolSize } = this.proposals(v.deckId, input, input.baselineVersionId);
    return { possible: gen.candidates.length, poolSize, skipped: { ...gen.skipped }, first: gen.candidates.slice(0, 8).map((c) => c.substitution) };
  }

  /** Proposes this round's candidates and keeps those Forge and the house rules accept. */
  private async generateRound(opt: OptimizationRow, state: OptimizationState, deckVersionId: string, candidateDeckId: string): Promise<OptimizationState['rounds'][number]> {
    const { store } = this.deps;
    const cfg = opt.config;
    const previousStages = state.rounds.flatMap((r) => r.stages.map((s) => s.experimentId));
    const signals = this.signals(state.rounds.length === 0 ? [state.baselineExperimentId!] : previousStages, deckVersionId);
    // Decks already evaluated (the baseline and every earlier round's deck) are not proposed again.
    const exclude = new Set<string>();
    for (const id of [opt.baselineVersionId, ...state.rounds.map((r) => r.deckVersionId)]) {
      const v = store.decks.getVersion(id);
      if (v) exclude.add(deckKey(mainEntries(parseDck(v.dckText))));
    }
    const { list, meta, gen } = this.proposals(opt.deckId, cfg, deckVersionId, signals, exclude);

    const wanted = cfg.budget.stages[0]!.candidates;
    const rules = this.deps.settings().deckRules;
    const round: OptimizationState['rounds'][number] = {
      index: state.rounds.length,
      deckVersionId,
      generated: gen.candidates.length,
      skipped: { ...gen.skipped, house_rules: 0 },
      candidates: [],
      rejected: [],
      stages: [],
      winnerVersionId: null,
      outcome: null,
    };
    const maxForgeChecks = wanted * 3 + 20;
    let forgeChecks = 0;
    for (const cand of gen.candidates) {
      if (round.candidates.length >= wanted || forgeChecks >= maxForgeChecks) break;
      const next = applyToList(list, cand.substitution);
      const houseProblems = checkDeckRules(cardInfo(next, meta), rules);
      if (houseProblems.length > 0) {
        round.skipped.house_rules = (round.skipped.house_rules ?? 0) + 1;
        continue;
      }
      const changes = [...state.changes, cand.substitution];
      const v = store.decks.addCandidateVersion(candidateDeckId, { ...next, name: list.name }, deckVersionId, `Optimizer candidate: ${describeChanges(changes)}`);
      forgeChecks++;
      const validation = v.validation ?? (await this.deps.validate(v.id));
      if (!validation.valid) {
        round.rejected.push({ substitution: cand.substitution, by: 'forge', reason: [...validation.problems, ...validation.unsupportedCards.map((c) => `${c} is not supported`)].join('; ') || 'rejected' });
        continue;
      }
      round.candidates.push({ versionId: v.id, substitution: cand.substitution, reasons: cand.reasons, eliminatedAfterStage: null });
    }
    return round;
  }
}
