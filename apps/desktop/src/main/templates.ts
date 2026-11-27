import { randomInt } from 'node:crypto';
import type { ExperimentRow, Store } from '@mana-lab/database';
import { parseDck, serializeDck } from '@mana-lab/domain';
import { applyTemplate, describeTemplateChanges, EXPERIMENT_TEMPLATES } from '../shared/templates.js';
import type { AppSettings } from '../shared/settings.js';
import type { DeckService } from './deck-service.js';
import { experimentPairs } from './experiment-pairs.js';

export interface TemplateInput {
  templateId: string;
  /** Variant templates: the card that absorbs the difference in copies. */
  fillCard?: string | undefined;
  /** Variant templates: the opponents both versions play. */
  opponentVersionIds: string[];
  games: number;
}

function userDeckByName(store: Store, name: string) {
  const d = store.decks.list().find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!d) throw new Error(`${name} is not in your decks; import the example decks first`);
  return d;
}

/**
 * Creates and returns the experiment for a bundled template (spec 16.1). A variant template saves
 * the variant as its own deck (a new version when it already exists) and asks Forge to validate it
 * before any game is played.
 */
export async function createTemplateExperiment(deps: { store: Store; decks: DeckService; settings: () => AppSettings }, input: TemplateInput): Promise<ExperimentRow> {
  const { store } = deps;
  const t = EXPERIMENT_TEMPLATES.find((x) => x.id === input.templateId);
  if (!t || t.kind === 'optimize') throw new Error('Unknown experiment template');
  const s = deps.settings();
  const common = {
    startingPlayer: 'alternating' as const,
    baseSeed: String(randomInt(1, 2 ** 31 - 1)),
    ...(s.maxTurns ? { maxTurns: s.maxTurns } : {}),
    timeoutMs: s.gameTimeoutMs,
    workers: s.workers,
    logging: 'sampled' as const,
    aiProfileIds: ['', ''],
    batchSize: s.batchSize,
    gamesPerMatchup: input.games,
  };

  if (t.kind === 'round_robin') {
    const ids = t.decks.map((n) => userDeckByName(store, n).latestVersion.id);
    const pairs = experimentPairs({ mode: 'round_robin', deckVersionIds: ids });
    return store.experiments.create(
      { ...common, name: t.title, deckVersionIds: ids, mode: 'round_robin' },
      pairs.map(([a, b]) => ({ deckVersionAId: a, deckVersionBId: b, games: input.games })),
    );
  }

  const base = userDeckByName(store, t.deck);
  const baseVersion = store.decks.getVersion(base.latestVersion.id)!;
  const { list, changes } = applyTemplate(parseDck(baseVersion.dckText), t, input.fillCard?.trim() || t.fillDefault);
  const name = `${base.name} — ${t.variantName}`;
  const note = `${t.title}: ${describeTemplateChanges(changes)} (from ${base.name} v${baseVersion.versionNumber}).`;
  const existing = store.decks.list().find((d) => d.name === name);
  const variant = existing
    ? (await deps.decks.saveVersion(existing.id, serializeDck({ ...list, name }), note)).version
    : store.decks.create({ ...list, name }, { name, description: `${t.question} ${note}`, source: `template ${t.id}` }).version;
  const validation = await deps.decks.validate(variant.id);
  if (!validation.valid) throw new Error(`Forge rejects the variant: ${[...validation.problems, ...validation.unsupportedCards].join('; ')}`);

  const opponents = input.opponentVersionIds.filter((v) => v !== baseVersion.id && v !== variant.id);
  if (opponents.length === 0) throw new Error('Choose at least one opponent');
  for (const o of opponents) if (!store.decks.getVersion(o)) throw new Error('Deck version not found');
  const variants = [baseVersion.id, variant.id];
  const pairs = experimentPairs({ mode: 'variant_comparison', deckVersionIds: variants, opponentVersionIds: opponents });
  return store.experiments.create(
    { ...common, name: `${t.title} (${describeTemplateChanges(changes)})`, deckVersionIds: [...variants, ...opponents], mode: 'variant_comparison' },
    pairs.map(([a, b]) => ({ deckVersionAId: a, deckVersionBId: b, games: input.games })),
  );
}

