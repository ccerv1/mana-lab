import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDck, type SimulationGameResult } from '@mana-lab/domain';
import { Database, MIGRATIONS, openStore } from '../src/index.js';

const decksDir = path.resolve(import.meta.dirname, '../../../resources/decks');
const blue = parseDck(readFileSync(path.join(decksDir, 'blue-tempo.dck'), 'utf8'));
const dark = parseDck(readFileSync(path.join(decksDir, 'dark-dreams.dck'), 'utf8'));

const memStore = () => openStore(':memory:');

// Labelled synthetic result for persistence tests (not engine output).
function result(gameIndex: number, outcome: SimulationGameResult['outcome'], winnerSeat: number | null, a: string, b: string): SimulationGameResult {
  return {
    simulationId: 'synthetic',
    gameIndex,
    seed: String(1000 + gameIndex),
    outcome,
    winnerSeat,
    winnerDeckId: winnerSeat === null ? null : winnerSeat === 0 ? a : b,
    startingSeat: gameIndex % 2,
    turns: 12,
    durationMs: 900,
    winCondition: outcome === 'win' ? 'AllOpponentsLost' : null,
    error: null,
    players: [
      { seat: 0, deckId: a, finalLife: 5, poison: 0, mulligans: 0, lossReason: null, cards: { Island: { drawn: 3, openingHand: 2, cast: 0, landsPlayed: 3 } } },
      { seat: 1, deckId: b, finalLife: 0, poison: 0, mulligans: 1, lossReason: 'LifeReachedZero', cards: { Swamp: { drawn: 2, openingHand: 1, cast: 0, landsPlayed: 2 } } },
    ],
  };
}

describe('database', () => {
  it('migrates to the latest schema version and is idempotent on reopen', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'manalab-db-')), 'mana-lab.sqlite');
    const a = Database.open(file);
    expect(a.schemaVersion).toBe(MIGRATIONS.at(-1)?.version);
    a.close();
    const b = Database.open(file);
    expect(b.schemaVersion).toBe(MIGRATIONS.at(-1)?.version);
    expect(b.get<{ journal_mode: string }>('PRAGMA journal_mode')?.journal_mode).toBe('wal');
    expect(b.get<{ foreign_keys: number }>('PRAGMA foreign_keys')?.foreign_keys).toBe(1);
    b.close();
  });

  it('rolls back failed transactions', () => {
    const s = memStore();
    expect(() =>
      s.db.transaction(() => {
        s.settings.set('x', 1);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(s.settings.get('x')).toBeUndefined();
  });
});

describe('decks and versions', () => {
  it('imports a deck as version 1 with its cards and printings', () => {
    const s = memStore();
    const { deck, version } = s.decks.create(blue, { source: 'blue-tempo.dck' });
    expect(deck.name).toBe('Blue Tempo');
    expect(version.versionNumber).toBe(1);
    expect(version.mainCount).toBe(60);
    const cards = s.decks.versionCards(version.id);
    expect(cards.reduce((n, c) => n + c.quantity, 0)).toBe(60);
    expect(cards.find((c) => c.name === 'Psychic Venom')).toMatchObject({ quantity: 4, setCode: 'LEA' });
    expect(parseDck(version.dckText).main).toEqual(blue.main);
  });

  it('creates a new version only when content changes', () => {
    const s = memStore();
    const { deck, version: v1 } = s.decks.create(blue);
    const same = s.decks.addVersion(deck.id, { ...blue, main: [...blue.main].reverse() });
    expect(same.created).toBe(false);
    expect(same.version.id).toBe(v1.id);

    const islands23 = {
      ...blue,
      main: blue.main.map((e) => (e.name === 'Island' ? { ...e, quantity: 23 } : e.name === 'Twiddle' ? null : e)).filter((e) => e !== null),
    };
    const v2 = s.decks.addVersion(deck.id, islands23, '23 Islands, no Twiddle');
    expect(v2.created).toBe(true);
    expect(v2.version.versionNumber).toBe(2);
    expect(v2.version.parentVersionId).toBe(v1.id);
    expect(s.decks.versions(deck.id).map((v) => v.versionNumber)).toEqual([2, 1]);
    // the original version is untouched
    expect(s.decks.versionCards(v1.id).find((c) => c.name === 'Island')?.quantity).toBe(22);
  });

  it('refuses to modify a stored version', () => {
    const s = memStore();
    const { version } = s.decks.create(blue);
    expect(() => s.db.run("UPDATE deck_versions SET dck_text = 'x' WHERE id = $id", { id: version.id })).toThrow(/immutable/);
    expect(() => s.db.run('UPDATE deck_cards SET quantity = 1 WHERE deck_version_id = $id', { id: version.id })).toThrow(/immutable/);
    // validation metadata may still be attached
    s.decks.setValidation(version.id, { name: 'Blue Tempo', valid: true, mainCount: 60, sideboardCount: 0, problems: [], unsupportedCards: [], format: 'Constructed', cards: [] }, 'abc');
    expect(s.decks.getVersion(version.id)?.validation?.valid).toBe(true);
  });

  it('duplicates a version into a new deck and lists decks', () => {
    const s = memStore();
    const { version } = s.decks.create(dark);
    s.decks.create(blue);
    const copy = s.decks.duplicate(version.id, 'Dark Dreams (no Howling Mine)');
    expect(copy.deck.source).toBe('Dark Dreams v1');
    const list = s.decks.list();
    expect(list).toHaveLength(3);
    expect(list.every((d) => d.latestVersion.mainCount === 60)).toBe(true);
  });

  it('stores Forge card metadata against card names', () => {
    const s = memStore();
    s.decks.create(blue);
    expect(s.decks.cardNamesNeedingMetadata()).toContain('Prodigal Sorcerer');
    s.cards.applyForgeResolutions([
      { query: 'Prodigal Sorcerer', found: true, forgeName: 'Prodigal Sorcerer', supported: true, manaCost: '{2}{U}', manaValue: 3, colors: 'U', typeLine: 'Creature - Human Wizard', oracleText: '{T}: deals 1 damage' },
    ]);
    expect(s.cards.get('prodigal sorcerer')).toMatchObject({ manaValue: 3, colors: 'U', metadataSource: 'forge' });
    expect(s.decks.cardNamesNeedingMetadata()).not.toContain('Prodigal Sorcerer');
  });
});

describe('experiments and results', () => {
  function setup() {
    const s = memStore();
    const a = s.decks.create(blue).version.id;
    const b = s.decks.create(dark).version.id;
    const exp = s.experiments.create(
      {
        name: 'Blue vs Dark',
        deckVersionIds: [a, b],
        mode: 'head_to_head',
        gamesPerMatchup: 10,
        startingPlayer: 'alternating',
        baseSeed: '42',
        timeoutMs: 60000,
        workers: 2,
        logging: 'summary',
        aiProfileIds: ['', ''],
      },
      [{ deckVersionAId: a, deckVersionBId: b, games: 10 }],
    );
    const [matchup] = s.experiments.matchups(exp.id);
    return { s, a, b, exp, matchup: matchup! };
  }

  it('persists results idempotently and never stores cancelled games', () => {
    const { s, a, b, exp, matchup } = setup();
    const run = s.experiments.createRun({ experimentId: exp.id, matchupId: matchup.id, workerIndex: 0, start: 0, count: 5, attempt: 1, engineCommit: 'c0ffee' });
    expect(s.experiments.insertResult(exp.id, matchup.id, run, result(0, 'win', 0, a, b), 'c0ffee')).toBe(true);
    expect(s.experiments.insertResult(exp.id, matchup.id, run, result(0, 'win', 0, a, b), 'c0ffee')).toBe(false);
    expect(s.experiments.insertResult(exp.id, matchup.id, run, result(1, 'timeout', null, a, b), 'c0ffee')).toBe(true);
    expect(s.experiments.insertResult(exp.id, matchup.id, run, result(2, 'cancelled', null, a, b), 'c0ffee')).toBe(false);
    expect(s.experiments.insertResult(exp.id, matchup.id, run, result(3, 'win', 1, a, b), 'c0ffee')).toBe(true);
    expect([...s.experiments.completedIndices(matchup.id)].sort()).toEqual([0, 1, 3]);
    const counts = s.experiments.counts(exp.id);
    expect(counts).toMatchObject({ gamesRequested: 10, gamesRecorded: 3, winsA: 1, winsB: 1, outcomes: { win: 2, timeout: 1 } });
    const parsed = s.experiments.results({ experimentId: exp.id });
    expect(parsed.map((r) => r.gameIndex)).toEqual([0, 1, 3]);
    expect(s.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM card_game_stats')?.n).toBe(6);
    expect(s.experiments.engineCommits(exp.id)).toEqual(['c0ffee']);
  });

  it('marks running experiments as interrupted on startup', () => {
    const { s, exp, matchup } = setup();
    s.experiments.setStatus(exp.id, 'running', { started: true, engineCommit: 'c0ffee' });
    s.experiments.createRun({ experimentId: exp.id, matchupId: matchup.id, workerIndex: 0, start: 0, count: 5, attempt: 1, engineCommit: 'c0ffee' });
    expect(s.experiments.markInterrupted()).toEqual([exp.id]);
    expect(s.experiments.get(exp.id)?.status).toBe('interrupted');
    expect(s.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM simulation_runs WHERE status = 'running'")?.n).toBe(0);
  });

  it('deletes an experiment with its results but keeps deck versions', () => {
    const { s, a, b, exp, matchup } = setup();
    s.experiments.insertResult(exp.id, matchup.id, null, result(0, 'win', 0, a, b), 'c0ffee');
    expect(s.experiments.experimentsUsingVersion(a)).toEqual([exp.id]);
    s.experiments.delete(exp.id);
    expect(s.experiments.get(exp.id)).toBeUndefined();
    expect(s.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM simulation_results')?.n).toBe(0);
    expect(s.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM card_game_stats')?.n).toBe(0);
    expect(s.decks.getVersion(a)).toBeDefined();
  });
});
