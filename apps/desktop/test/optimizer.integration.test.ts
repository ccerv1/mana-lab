/**
 * Deck optimizer against the real Forge engine: catalog, collection constraints, Forge validation
 * of every candidate, successive halving, independent validation and saving the result.
 * Requires `pnpm engine:build`; skipped when the bridge jar is missing.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_DECK_RULES } from '@mana-lab/analytics';
import { parseCollectionText } from '@mana-lab/card-data';
import { openStore } from '@mana-lab/database';
import { parseDck, type OptimizationConfig } from '@mana-lab/domain';
import { missingArtifacts, resolveDevEnginePaths } from '@mana-lab/engine-client';
import { CatalogService } from '../src/main/catalog-service.js';
import { DeckService } from '../src/main/deck-service.js';
import { EnginePool } from '../src/main/engine-pool.js';
import { ExperimentScheduler } from '../src/main/experiment-scheduler.js';
import { optimizationDetail, optimizationList } from '../src/main/optimizer-report.js';
import { deckKey } from '@mana-lab/optimizer';
import { applyToList, mainEntries, OptimizerService } from '../src/main/optimizer-service.js';
import { applyTemplate, EXPERIMENT_TEMPLATES, type VariantTemplate } from '../src/shared/templates.js';

const repo = path.resolve(import.meta.dirname, '../../..');
const paths = resolveDevEnginePaths(repo);
const deck = (n: string) => parseDck(readFileSync(path.join(repo, 'resources', 'decks', `${n}.dck`), 'utf8'));
const work = mkdtempSync(path.join(tmpdir(), 'manalab-opt-'));
const pool = new EnginePool({ paths, javaPath: () => 'java', forgeHomeRoot: path.join(work, 'forge-home'), logDir: path.join(work, 'logs') });

describe.skipIf(missingArtifacts(paths).length > 0)('OptimizerService (real engine)', () => {
  afterAll(() => pool.shutdown());

  it('every bundled template variant passes Forge validation', async () => {
    const store = openStore(path.join(work, 'templates.sqlite'));
    const decks = new DeckService(store, () => pool.utilityClient());
    for (const t of EXPERIMENT_TEMPLATES.filter((x): x is VariantTemplate => x.kind === 'variant')) {
      const base = deck(t.deck.toLowerCase().replace(/ /g, '-'));
      const { list } = applyTemplate(base, t, t.fillDefault);
      const v = store.decks.create({ ...list, name: `${t.deck} — ${t.variantName}` }).version;
      const validation = await decks.validate(v.id);
      expect(validation.valid, `${t.id}: ${validation.problems.join('; ')}`).toBe(true);
    }
  });

  it('finds, validates and saves a collection-feasible variant', { timeout: 900_000 }, async () => {
    const store = openStore(path.join(work, 'db.sqlite'));
    await new CatalogService(store, () => pool.startCatalogEngine(), paths.forgePin.commit).build();
    const decks = new DeckService(store, () => pool.utilityClient());
    const tempo = store.decks.create(deck('blue-tempo'));
    const aggro = store.decks.create(deck('green-aggro')).version.id;
    const dreams = store.decks.create(deck('dark-dreams')).version.id;
    await decks.validate(tempo.version.id);
    // The physical collection: a few blue cards. Dark Dreams (an active deck) also plays Counterspell.
    store.collection.importRows(parseCollectionText('2 Spell Blast\n3 Counterspell\n1 Mana Leak\n2 Psionic Blast\n1 Time Walk').rows);
    const owned = new Map(store.catalog.optimizerCards({ deckId: tempo.deck.id, names: [], owned: true }).map((c) => [c.name, c]));

    const scheduler = new ExperimentScheduler(store, pool, { batchSize: () => 8, heapMbPerWorker: () => 1024, progressIntervalMs: 0 });
    const optimizer = new OptimizerService({
      store,
      scheduler,
      validate: (id) => decks.validate(id),
      settings: () => ({ batchSize: 8, deckRules: DEFAULT_DECK_RULES }),
    });
    const phases: string[] = [];
    optimizer.on('progress', (p) => {
      if (phases.at(-1) !== p.phase) phases.push(p.phase);
    });
    const config: OptimizationConfig = {
      name: 'Tempo vs Aggro',
      baselineVersionId: tempo.version.id,
      opponents: [{ versionId: aggro, weight: 1 }],
      holdoutVersionIds: [dreams],
      objective: 'weighted',
      minimumWinRate: null,
      constraints: { locked: ['Psychic Venom'], excluded: ['Time Walk'], minLands: 20, maxLands: 23, allowedColors: 'U', preferredSets: null, roleMatching: 'same_role' },
      collection: 'unassigned',
      basicLandsUnlimited: true,
      maxSubstitutions: 1,
      budget: { baselineGames: 4, stages: [{ candidates: 3, games: 4 }, { candidates: 1, games: 6 }], validationGames: 8 },
      baseSeed: '4242',
      maxTurns: 60,
      timeoutMs: 60_000,
      workers: 2,
      aiProfileIds: ['', ''],
    };
    expect(() => optimizer.create({ ...config, opponents: [{ versionId: tempo.version.id, weight: 1 }] })).toThrow(/own opponent/);
    const opt = optimizer.create(config);
    const status = await optimizer.run(opt.id);
    const detail = optimizationDetail(store, opt.id, null);
    expect(status, detail.optimization.error ?? '').toBe('completed');
    expect(phases[0]).toBe('Baseline');
    expect(phases).toContain('Round 1 · stage 1 of 2: 3 candidates × 4 games');

    // Phases are hidden experiments with separate seeds; the candidate deck is hidden too.
    const experiments = store.optimizations.experimentIds(opt.id).map((id) => store.experiments.get(id)!);
    expect(store.experiments.list().map((e) => e.id)).toEqual([]);
    expect(new Set(experiments.map((e) => e.config.baseSeed)).size).toBe(experiments.length);
    expect(store.decks.list().map((d) => d.name).sort()).toEqual(['Blue Tempo', 'Dark Dreams', 'Green Aggro']);

    const round = opt && store.optimizations.get(opt.id)!.state.rounds[0]!;
    expect(round.candidates).toHaveLength(3);
    for (const c of round.candidates) {
      const v = store.decks.getVersion(c.versionId)!;
      expect(v.validation?.valid).toBe(true); // Forge accepted every candidate that played
      expect(c.substitution.remove).not.toBe('Psychic Venom'); // locked
      expect(c.substitution.add).not.toBe('Time Walk'); // excluded
      const main = mainEntries(parseDck(v.dckText));
      const added = main.find((e) => e.name === c.substitution.add)!;
      const own = owned.get(c.substitution.add);
      if (c.substitution.add !== 'Island') {
        // Never more copies than owned minus those the user's other decks use.
        expect(own).toBeDefined();
        expect(added.quantity).toBeLessThanOrEqual(own!.owned - own!.neededElsewhere);
      }
      const lands = main.filter((e) => e.name === 'Island').reduce((n, e) => n + e.quantity, 0);
      expect(lands).toBeGreaterThanOrEqual(20);
      expect(lands).toBeLessThanOrEqual(23);
    }
    expect(round.stages.map((s) => s.games)).toEqual([4, 6]);
    expect(round.candidates.filter((c) => c.eliminatedAfterStage === 0)).toHaveLength(2);

    expect(detail.baseline?.perOpponent[0]?.decisive).toBeLessThanOrEqual(4);
    expect(detail.rounds[0]!.leaderboard.some((r) => r.substitution === null)).toBe(true);
    const total = experiments.reduce((n, e) => n + store.experiments.counts(e.id).gamesRecorded, 0);
    expect(detail.gamesRecorded).toBe(total);
    expect(total).toBeLessThanOrEqual(detail.planned.total);

    if (detail.recommendation) {
      const v = detail.recommendation.validation!;
      expect(v.status).toBe('completed');
      expect(v.perOpponent.map((p) => [p.opponent.name, p.holdout])).toEqual([
        ['Green Aggro', false],
        ['Dark Dreams', true],
      ]);
      for (const p of v.perOpponent) {
        expect(p.baseline.decisive).toBeLessThanOrEqual(8);
        expect(p.candidate.decisive).toBeLessThanOrEqual(8);
      }
      expect(['improved', 'inconclusive', 'worse', null]).toContain(v.verdict);
      const saved = await optimizer.saveRecommendation(opt.id, (deckId, text, notes) => decks.saveVersion(deckId, text, notes));
      expect(saved.versionNumber).toBe(2);
      const v2 = store.decks.getVersion(saved.versionId)!;
      expect(v2.deckId).toBe(tempo.deck.id);
      expect(v2.notes).toMatch(/^Optimizer recommendation "Tempo vs Aggro" from v1: −1 .+, \+1 .+\. Independent validation: /);
      expect(store.optimizations.get(opt.id)!.state.savedVersionId).toBe(saved.versionId);
      console.log(`recommendation ${JSON.stringify(detail.recommendation.changes)}, verdict ${v.verdict}`);
    } else {
      expect(detail.rounds[0]!.outcome).toBe('plateau');
      await expect(optimizer.saveRecommendation(opt.id, async () => ({ version: { id: '', versionNumber: 0 } }))).rejects.toThrow(/no recommendation/);
      console.log('no candidate beat the baseline');
    }
    expect(optimizationList(store).map((o) => o.status)).toEqual(['completed']);
    console.log(`games: ${total}; skipped ${JSON.stringify(round.skipped)}; rejected ${round.rejected.length}`);

    // Multi-copy changes: more variants under the same constraints, and Forge accepts a two-copy swap.
    const multiConstraints = { ...config.constraints, maxCopies: 2 };
    const single = optimizer.preview(config);
    const multi = optimizer.preview({ ...config, constraints: multiConstraints });
    expect(multi.possible).toBeGreaterThan(single.possible);
    expect(multi.skipped).toEqual(single.skipped);
    const { gen, list } = optimizer.proposals(tempo.deck.id, { ...config, constraints: multiConstraints }, tempo.version.id);
    const twoCopy = gen.candidates.find((c) => c.substitution.copies === 2 && c.substitution.add !== 'Island');
    expect(twoCopy, 'a two-copy swap of a spell').toBeDefined();
    const next = applyToList(list, twoCopy!.substitution);
    expect(deckKey(mainEntries(next))).toBe(twoCopy!.key);
    const own = owned.get(twoCopy!.substitution.add)!;
    expect(mainEntries(next).find((e) => e.name === twoCopy!.substitution.add)!.quantity).toBeLessThanOrEqual(own.owned - own.neededElsewhere);
    const variant = store.decks.create({ ...next, name: 'Blue Tempo (two-copy variant)' }).version;
    const accepted = await decks.validate(variant.id);
    expect(accepted.valid, accepted.problems.join('; ')).toBe(true);
    console.log(`two-copy variant: ${JSON.stringify(twoCopy!.substitution)}; ${single.possible} → ${multi.possible} possible`);

    // Sideboard swaps: a card in the sideboard (not in the collection) comes in, the cut copy goes out
    // to the sideboard, and Forge accepts the result. Without the option the card is never proposed.
    const withSide = store.decks.create({ ...deck('blue-tempo'), name: 'Blue Tempo with sideboard', sideboard: [{ name: 'Blue Elemental Blast', quantity: 2, setCode: 'LEA' }] }).version;
    const sideSettings = { ...config, constraints: { ...config.constraints, useSideboard: true } };
    const swaps = optimizer.proposals(withSide.deckId, sideSettings, withSide.id);
    const swap = swaps.gen.candidates.find((c) => c.substitution.add === 'Blue Elemental Blast');
    expect(swap?.substitution.fromSideboard, 'a sideboard swap is proposed').toBe(true);
    expect(optimizer.proposals(withSide.deckId, config, withSide.id).gen.candidates.some((c) => c.substitution.add === 'Blue Elemental Blast')).toBe(false);
    const swapped = applyToList(swaps.list, swap!.substitution);
    expect(swapped.sideboard.reduce((n, e) => n + e.quantity, 0)).toBe(2);
    expect(swapped.sideboard.some((e) => e.name === swap!.substitution.remove)).toBe(true);
    const swappedVersion = store.decks.addCandidateVersion(withSide.deckId, swapped, withSide.id, 'sideboard swap check');
    const swapCheck = await decks.validate(swappedVersion.id);
    expect(swapCheck.valid, swapCheck.problems.join('; ')).toBe(true);
    console.log(`sideboard swap: ${JSON.stringify(swap!.substitution)}`);
  });
});
