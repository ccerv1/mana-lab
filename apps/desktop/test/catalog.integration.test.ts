/** Builds the card catalog from the real Forge engine and checks what the deck builder relies on. */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { analyzeDeck, type DeckCardInfo } from '@mana-lab/analytics';
import { parseCollectionText } from '@mana-lab/card-data';
import { openStore } from '@mana-lab/database';
import { parseDck } from '@mana-lab/domain';
import { missingArtifacts, resolveDevEnginePaths } from '@mana-lab/engine-client';
import { CatalogService } from '../src/main/catalog-service.js';
import { EnginePool } from '../src/main/engine-pool.js';

const repo = path.resolve(import.meta.dirname, '../../..');
const paths = resolveDevEnginePaths(repo);
const work = mkdtempSync(path.join(tmpdir(), 'manalab-catalog-'));
const pool = new EnginePool({ paths, javaPath: () => 'java', forgeHomeRoot: path.join(work, 'forge-home'), logDir: path.join(work, 'logs') });

describe.skipIf(missingArtifacts(paths).length > 0)('card catalog from Forge (real engine)', () => {
  const store = openStore(path.join(work, 'db.sqlite'));
  afterAll(() => pool.shutdown());

  it('imports every card and printing, then searches locally', async () => {
    const service = new CatalogService(store, () => pool.startCatalogEngine(), paths.forgePin.commit);
    const progress: number[] = [];
    service.on('status', (s) => progress.push(s.done));
    const t0 = Date.now();
    const status = await service.build();
    const ms = Date.now() - t0;
    expect(status).toMatchObject({ ready: true, engineCommit: paths.forgePin.commit });
    expect(status.cards).toBeGreaterThan(30_000);
    expect(status.printings).toBeGreaterThan(90_000);
    expect(status.sets).toBeGreaterThan(500);
    expect(progress.at(-1)).toBe(status.cards);
    expect(ms).toBeLessThan(120_000);
    // A second ensure() is a no-op for the same engine commit.
    await expect(service.ensure()).resolves.toMatchObject({ builtAt: status.builtAt });

    const t1 = Date.now();
    const bolt = store.catalog.search({ text: 'lightning bolt' });
    expect(Date.now() - t1).toBeLessThan(200);
    expect(bolt.rows[0]?.name).toBe('Lightning Bolt');
    expect(store.catalog.search({ text: 'lim dul vault' }).rows.map((r) => r.name)).toContain("Lim-Dûl's Vault");
    const venom = store.catalog.card('Psychic Venom')!;
    expect(venom.printings.map((p) => p.setCode)).toContain('LEA');
    expect(venom.roles).toEqual(expect.arrayContaining(['threat', 'mana_denial']));
    // Forge's own hint that its AI cannot play a card well (AI:RemoveDeck:All).
    const hints = store.catalog.lookup(['Twiddle', 'Counterspell']);
    expect(hints.Twiddle?.aiPlayable).toBe(false);
    expect(hints.Counterspell?.aiPlayable).toBe(true);
    const maze = store.catalog.lookup(['Maze of Ith'])['Maze of Ith']!;
    expect(maze).toMatchObject({ isLand: true, mana: { produces: '' } });
  });

  it('analyses the owner\'s Dark Dreams list from catalog data', () => {
    const list = parseDck(readFileSync(path.join(repo, 'resources', 'decks', 'dark-dreams.dck'), 'utf8'));
    const meta = store.catalog.lookup(list.main.map((e) => e.name));
    const cards: DeckCardInfo[] = list.main.map((e) => {
      const m = meta[e.name];
      return {
        name: e.name,
        quantity: e.quantity,
        zone: 'main',
        known: !!m,
        manaValue: m?.manaValue ?? null,
        manaCost: m?.manaCost ?? null,
        typeLine: m?.typeLine ?? null,
        isLand: m?.isLand ?? false,
        isBasicLand: m?.isBasicLand ?? false,
        isCreature: m?.typeLine?.includes('Creature') ?? false,
        mana: m?.mana ?? null,
        roles: m?.roles ?? [],
      };
    });
    const a = analyzeDeck(cards);
    expect(a.unknownCards).toEqual([]);
    expect(a.mainCount).toBe(60);
    expect(a.landCount).toBe(24);
    expect(a.sources.manaLands).toBe(23);
    expect(a.sources.otherLands.map((l) => l.name)).toEqual(['Maze of Ith']);
    expect(a.sources.rocks.map((r) => r.name).sort()).toEqual(['Fellwar Stone', 'Sol Ring']);
    expect(a.sources.rituals.map((r) => r.name)).toEqual(['Dark Ritual']);
    expect(a.creatureCount).toBe(0);
    expect(a.colorsUsed).toEqual(['U', 'B', 'R']);
    expect(a.roles.countermagic).toBeGreaterThanOrEqual(5);
  });

  it('imports a collection list against the real catalog', () => {
    const out = store.collection.importRows(parseCollectionText('4 Psychic Venom|LEA\n22 Island\n1 Mirror Universe (LEG)\n1 Not A Card').rows);
    expect(out).toMatchObject({ added: 27, cards: 3 });
    expect(out.errors).toHaveLength(1);
  });
});
