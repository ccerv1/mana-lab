import { differenceInterval, weightedDifferenceInterval, wilsonInterval, type Interval } from '@mana-lab/analytics';
import type { OptimizationRow, Store } from '@mana-lab/database';
import { parseDck } from '@mana-lab/domain';
import { compareObjective, plannedGames, type OpponentRecord } from '@mana-lab/optimizer';
import type { DeckRef } from '../shared/api.js';
import type { LeaderboardRow, OptimizationDetail, OptimizationListRow, OptimizationProgress, RateWithInterval, Substitution, Verdict } from '../shared/optimizer.js';
import { mainEntries, participantRecords, scoreOf } from './optimizer-service.js';

function deckRef(store: Store, versionId: string): DeckRef {
  const v = store.decks.getVersion(versionId);
  const d = v ? store.decks.getDeck(v.deckId) : undefined;
  return { deckId: d?.id ?? '', versionId, name: d?.name ?? '(deleted deck)', versionNumber: v?.versionNumber ?? 0 };
}

const rate = (r: OpponentRecord | undefined): RateWithInterval => ({
  wins: r?.wins ?? 0,
  decisive: r?.decisive ?? 0,
  winRate: wilsonInterval(r?.wins ?? 0, r?.decisive ?? 0),
});

export function verdictOf(d: Interval): Verdict | null {
  if (Number.isNaN(d.point)) return null;
  if (d.low > 0) return 'improved';
  if (d.high < 0) return 'worse';
  return 'inconclusive';
}

function phaseLabel(o: OptimizationRow): string {
  if (o.status === 'completed') return 'Done';
  const s = o.state;
  if (s.phase === 'validation') return 'Independent validation';
  if (s.phase === 'search') return `Round ${Math.max(1, s.rounds.length)}`;
  return s.phase === 'done' ? 'Done' : 'Baseline';
}

/** Net sideboard difference between two deck texts (sideboard swaps move cards both ways). */
function sideboardNet(fromDck: string | undefined, toDck: string | undefined): { remove: Array<{ name: string; count: number }>; add: Array<{ name: string; count: number }> } {
  const count = (dck: string | undefined) => {
    const m = new Map<string, { name: string; n: number }>();
    if (!dck) return m;
    for (const e of parseDck(dck).sideboard) {
      const cur = m.get(e.name.toLowerCase()) ?? { name: e.name, n: 0 };
      cur.n += e.quantity;
      m.set(e.name.toLowerCase(), cur);
    }
    return m;
  };
  const a = count(fromDck);
  const b = count(toDck);
  const remove: Array<{ name: string; count: number }> = [];
  const add: Array<{ name: string; count: number }> = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const d = (b.get(k)?.n ?? 0) - (a.get(k)?.n ?? 0);
    const name = b.get(k)?.name ?? a.get(k)!.name;
    if (d < 0) remove.push({ name, count: -d });
    if (d > 0) add.push({ name, count: d });
  }
  const byName = (x: { name: string }, y: { name: string }) => x.name.localeCompare(y.name);
  return { remove: remove.sort(byName), add: add.sort(byName) };
}

function netChanges(changes: readonly Substitution[]): { remove: Array<{ name: string; count: number }>; add: Array<{ name: string; count: number }> } {
  const delta = new Map<string, number>();
  for (const c of changes) {
    const n = c.copies ?? 1;
    delta.set(c.remove, (delta.get(c.remove) ?? 0) - n);
    delta.set(c.add, (delta.get(c.add) ?? 0) + n);
  }
  const entries = [...delta.entries()].filter(([, n]) => n !== 0).sort((a, b) => a[0].localeCompare(b[0]));
  return {
    remove: entries.filter(([, n]) => n < 0).map(([name, n]) => ({ name, count: -n })),
    add: entries.filter(([, n]) => n > 0).map(([name, n]) => ({ name, count: n })),
  };
}

function validationVerdict(store: Store, o: OptimizationRow): Verdict | null {
  const id = o.state.validationExperimentId;
  if (!id || store.experiments.get(id)?.status !== 'completed' || !o.state.finalVersionId) return null;
  const rec = participantRecords(store, [id]);
  const base = new Map((rec.get(o.config.baselineVersionId) ?? []).map((r) => [r.opponentId, r]));
  const cand = new Map((rec.get(o.state.finalVersionId) ?? []).map((r) => [r.opponentId, r]));
  return verdictOf(
    weightedDifferenceInterval(
      o.config.opponents.map((op) => ({
        weight: op.weight,
        a: { wins: cand.get(op.versionId)?.wins ?? 0, n: cand.get(op.versionId)?.decisive ?? 0 },
        b: { wins: base.get(op.versionId)?.wins ?? 0, n: base.get(op.versionId)?.decisive ?? 0 },
      })),
    ),
  );
}

export function optimizationList(store: Store): OptimizationListRow[] {
  return store.optimizations.list().map((o) => ({
    id: o.id,
    name: o.name,
    status: o.status,
    deck: deckRef(store, o.baselineVersionId),
    opponents: o.config.opponents.length,
    createdAt: o.createdAt,
    completedAt: o.completedAt,
    phase: phaseLabel(o),
    verdict: validationVerdict(store, o),
    changes: o.state.changes,
  }));
}

/** Everything the optimization page shows, recomputed from the persisted games. */
export function optimizationDetail(store: Store, id: string, progress: OptimizationProgress | null): OptimizationDetail {
  const o = store.optimizations.get(id);
  if (!o) throw new Error('Optimization not found');
  const cfg = o.config;
  const state = o.state;
  const experimentIds = store.optimizations.experimentIds(id);
  const latest = store.decks.latestVersion(o.deckId);
  const status = (expId: string) => store.experiments.get(expId)?.status ?? 'missing';

  let baseline: OptimizationDetail['baseline'] = null;
  if (state.baselineExperimentId) {
    const rec = participantRecords(store, [state.baselineExperimentId]).get(cfg.baselineVersionId);
    const byId = new Map((rec ?? []).map((r) => [r.opponentId, r]));
    baseline = {
      experimentId: state.baselineExperimentId,
      status: status(state.baselineExperimentId),
      perOpponent: cfg.opponents.map((op) => ({ opponentId: op.versionId, ...rate(byId.get(op.versionId)) })),
      score: scoreOf(rec, cfg).score,
    };
  }

  const rounds: OptimizationDetail['rounds'] = state.rounds.map((r, ri) => {
    const records = participantRecords(store, r.stages.map((s) => s.experimentId));
    const row = (versionId: string, substitution: Substitution | null, reasons: string[], eliminatedAfterStage: number | null): LeaderboardRow => {
      const v = scoreOf(records.get(versionId), cfg);
      return {
        versionId,
        substitution,
        reasons,
        eliminatedAfterStage,
        score: v.score,
        meetsMinimum: v.meetsMinimum,
        decisive: v.decisive,
        perOpponent: v.perOpponent.map((p) => ({ opponentId: p.opponentId, wins: p.wins, decisive: p.decisive, winRate: p.winRate })),
      };
    };
    const leaderboard = [row(r.deckVersionId, null, [], null), ...r.candidates.map((c) => row(c.versionId, c.substitution, c.reasons, c.eliminatedAfterStage))];
    leaderboard.sort((a, b) => {
      // Candidates that went further first, then by objective.
      const depth = (x: LeaderboardRow) => (x.substitution === null || x.eliminatedAfterStage === null ? 99 : x.eliminatedAfterStage);
      return (
        depth(b) - depth(a) ||
        compareObjective(
          { score: a.score, decisive: a.decisive, meetsMinimum: a.meetsMinimum, perOpponent: [] },
          { score: b.score, decisive: b.decisive, meetsMinimum: b.meetsMinimum, perOpponent: [] },
        )
      );
    });
    return {
      index: r.index,
      deckVersionId: r.deckVersionId,
      startChanges: state.changes.slice(0, ri),
      generated: r.generated,
      skipped: r.skipped,
      rejected: r.rejected,
      stages: r.stages.map((s) => {
        const counts = store.experiments.counts(s.experimentId);
        return {
          index: s.index,
          games: s.games,
          experimentId: s.experimentId,
          status: status(s.experimentId),
          decks: store.experiments.matchups(s.experimentId).length / Math.max(1, cfg.opponents.length),
          gamesRecorded: counts.gamesRecorded,
          gamesRequested: counts.gamesRequested,
        };
      }),
      leaderboard,
      winnerVersionId: r.winnerVersionId,
      outcome: r.outcome,
    };
  });

  let recommendation: OptimizationDetail['recommendation'] = null;
  if (state.finalVersionId) {
    const finalVersion = store.decks.getVersion(state.finalVersionId);
    const net = netChanges(state.changes);
    const sideboard = sideboardNet(store.decks.getVersion(cfg.baselineVersionId)?.dckText, finalVersion?.dckText);
    const finalMain = finalVersion ? mainEntries(parseDck(finalVersion.dckText)) : [];
    const meta = store.catalog.optimizerCards({ deckId: o.deckId, names: net.add.map((a) => a.name), owned: false });
    const collection = net.add.map((a) => {
      const m = meta.find((x) => x.name.toLowerCase() === a.name.toLowerCase());
      return {
        name: a.name,
        inDeck: finalMain.find((e) => e.name.toLowerCase() === a.name.toLowerCase())?.quantity ?? a.count,
        owned: m?.owned ?? 0,
        neededElsewhere: m?.neededElsewhere ?? 0,
        unlimited: cfg.collection === 'any' || (!!m?.isBasicLand && cfg.basicLandsUnlimited),
      };
    });

    let validation: NonNullable<OptimizationDetail['recommendation']>['validation'] = null;
    if (state.validationExperimentId) {
      const rec = participantRecords(store, [state.validationExperimentId]);
      const base = new Map((rec.get(cfg.baselineVersionId) ?? []).map((r) => [r.opponentId, r]));
      const cand = new Map((rec.get(state.finalVersionId) ?? []).map((r) => [r.opponentId, r]));
      const pair = (opId: string, weight: number) => ({
        weight,
        a: { wins: cand.get(opId)?.wins ?? 0, n: cand.get(opId)?.decisive ?? 0 },
        b: { wins: base.get(opId)?.wins ?? 0, n: base.get(opId)?.decisive ?? 0 },
      });
      const opponents = [...cfg.opponents.map((x) => ({ id: x.versionId, holdout: false })), ...cfg.holdoutVersionIds.map((x) => ({ id: x, holdout: true }))];
      const difference = weightedDifferenceInterval(cfg.opponents.map((x) => pair(x.versionId, x.weight)));
      const vStatus = status(state.validationExperimentId);
      validation = {
        experimentId: state.validationExperimentId,
        status: vStatus,
        perOpponent: opponents.map((x) => {
          const c = cand.get(x.id);
          const b = base.get(x.id);
          return {
            opponent: deckRef(store, x.id),
            holdout: x.holdout,
            baseline: rate(b),
            candidate: rate(c),
            difference: differenceInterval(c?.wins ?? 0, c?.decisive ?? 0, b?.wins ?? 0, b?.decisive ?? 0),
          };
        }),
        baselineScore: scoreOf(rec.get(cfg.baselineVersionId), cfg).score,
        candidateScore: scoreOf(rec.get(state.finalVersionId), cfg).score,
        difference,
        holdoutDifference: cfg.holdoutVersionIds.length > 0 ? weightedDifferenceInterval(cfg.holdoutVersionIds.map((x) => pair(x, 1))) : null,
        verdict: vStatus === 'completed' ? verdictOf(difference) : null,
      };
    }

    const rationale = rationaleLines(state.rounds, state.changes, cfg.collection, collection);
    recommendation = {
      finalVersionId: state.finalVersionId,
      changes: state.changes,
      net,
      sideboard,
      collection,
      validation,
      rationale,
      finalDck: finalVersion?.dckText ?? '',
      savedVersionId: state.savedVersionId,
    };
  }

  return {
    optimization: {
      id: o.id,
      name: o.name,
      status: o.status,
      error: o.error,
      createdAt: o.createdAt,
      startedAt: o.startedAt,
      completedAt: o.completedAt,
      config: cfg,
      phase: state.phase,
    },
    deck: deckRef(store, o.baselineVersionId),
    latestVersion: { id: latest?.id ?? o.baselineVersionId, versionNumber: latest?.versionNumber ?? 0 },
    opponents: cfg.opponents.map((x) => ({ ...deckRef(store, x.versionId), weight: x.weight })),
    holdouts: cfg.holdoutVersionIds.map((x) => deckRef(store, x)),
    planned: plannedGames(cfg.budget, cfg.opponents.length, cfg.holdoutVersionIds.length, cfg.maxSubstitutions),
    gamesRecorded: experimentIds.reduce((n, e) => n + store.experiments.counts(e).gamesRecorded, 0),
    progress,
    engineCommits: [...new Set(experimentIds.flatMap((e) => store.experiments.engineCommits(e)))],
    baseline,
    rounds,
    recommendation,
  };
}

/** Plain statements from the recorded data; no claims about why a card is better. */
function rationaleLines(
  rounds: OptimizationRow['state']['rounds'],
  changes: readonly Substitution[],
  collectionMode: OptimizationRow['config']['collection'],
  collection: Array<{ name: string; owned: number; neededElsewhere: number; unlimited: boolean }>,
): string[] {
  const lines: string[] = [];
  changes.forEach((c, i) => {
    const round = rounds[i];
    const n = c.copies ?? 1;
    const cand = round?.candidates.find(
      (x) => x.substitution.remove === c.remove && x.substitution.add === c.add && (x.substitution.copies ?? 1) === n && !!x.substitution.fromSideboard === !!c.fromSideboard,
    );
    const tried = round ? round.candidates.length : 0;
    lines.push(`Round ${i + 1}: −${n} ${c.remove}, +${n} ${c.add}${c.fromSideboard ? ' (swapped with the sideboard)' : ''} ranked first of ${tried} candidate${tried === 1 ? '' : 's'} and beat the round's starting deck on the same seeds.`);
    for (const r of cand?.reasons ?? []) lines.push(`  ${r}`);
  });
  if (collectionMode !== 'any') {
    for (const c of collection) {
      if (c.unlimited) continue;
      lines.push(`${c.name}: you own ${c.owned}${c.neededElsewhere > 0 ? `; your other decks use ${c.neededElsewhere}` : ''}.`);
    }
  }
  return lines;
}
