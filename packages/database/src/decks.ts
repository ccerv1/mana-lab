import { createHash, randomUUID } from 'node:crypto';
import {
  countCards,
  deckContentKey,
  parseDck,
  serializeDck,
  type DeckList,
  type DeckValidation,
} from '@mana-lab/domain';
import { cardIdFor, CardRepository } from './cards.js';
import { nowIso, type Database } from './db.js';

export interface DeckRow {
  id: string;
  name: string;
  description: string | null;
  archetype: string | null;
  tags: string[];
  source: string | null;
  archived: boolean;
  /** 'optimizer' decks hold an optimization's candidates; they are not listed with the user's decks. */
  kind: 'user' | 'optimizer';
  createdAt: string;
  updatedAt: string;
}

export interface DeckVersionRow {
  id: string;
  deckId: string;
  parentVersionId: string | null;
  versionNumber: number;
  contentHash: string;
  dckText: string;
  mainCount: number;
  sideboardCount: number;
  notes: string | null;
  validation: DeckValidation | null;
  validatedEngineCommit: string | null;
  createdAt: string;
}

export interface DeckCardRow {
  zone: 'main' | 'sideboard';
  quantity: number;
  name: string;
  setCode: string | null;
  collectorNumber: string | null;
  manaCost: string | null;
  manaValue: number | null;
  typeLine: string | null;
  colors: string | null;
}

export interface DeckSummary extends DeckRow {
  versionCount: number;
  latestVersion: Pick<DeckVersionRow, 'id' | 'versionNumber' | 'mainCount' | 'sideboardCount' | 'createdAt'> & {
    valid: boolean | null;
  };
}

interface DeckDb {
  id: string;
  name: string;
  description: string | null;
  archetype: string | null;
  tags: string;
  source: string | null;
  archived: number;
  kind: 'user' | 'optimizer';
  created_at: string;
  updated_at: string;
}

interface VersionDb {
  id: string;
  deck_id: string;
  parent_version_id: string | null;
  version_number: number;
  content_hash: string;
  dck_text: string;
  main_count: number;
  sideboard_count: number;
  notes: string | null;
  validation_json: string | null;
  validated_engine_commit: string | null;
  created_at: string;
}

const toDeck = (r: DeckDb): DeckRow => ({
  id: r.id,
  name: r.name,
  description: r.description,
  archetype: r.archetype,
  tags: JSON.parse(r.tags) as string[],
  source: r.source,
  archived: r.archived === 1,
  kind: r.kind ?? 'user',
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toVersion = (r: VersionDb): DeckVersionRow => ({
  id: r.id,
  deckId: r.deck_id,
  parentVersionId: r.parent_version_id,
  versionNumber: r.version_number,
  contentHash: r.content_hash,
  dckText: r.dck_text,
  mainCount: r.main_count,
  sideboardCount: r.sideboard_count,
  notes: r.notes,
  validation: r.validation_json ? (JSON.parse(r.validation_json) as DeckValidation) : null,
  validatedEngineCommit: r.validated_engine_commit,
  createdAt: r.created_at,
});

export function contentHash(list: DeckList): string {
  return createHash('sha256').update(deckContentKey(list)).digest('hex');
}

export class DeckRepository {
  private readonly cards: CardRepository;

  constructor(private readonly db: Database) {
    this.cards = new CardRepository(db);
  }

  /** Creates a deck with its first version. The deck's name comes from the list unless given. */
  create(list: DeckList, meta: { name?: string; description?: string; archetype?: string; tags?: string[]; source?: string } = {}) {
    return this.db.transaction(() => {
      const id = randomUUID();
      const now = nowIso();
      this.db.run(
        `INSERT INTO decks (id, name, description, archetype, tags, source, created_at, updated_at)
         VALUES ($id, $name, $description, $archetype, $tags, $source, $now, $now)`,
        {
          id,
          name: meta.name ?? list.name,
          description: meta.description ?? list.description ?? null,
          archetype: meta.archetype ?? null,
          tags: JSON.stringify(meta.tags ?? []),
          source: meta.source ?? null,
          now,
        },
      );
      const version = this.insertVersion(id, list, null, meta.source ? `Imported from ${meta.source}` : null);
      return { deck: this.getDeck(id)!, version };
    });
  }

  /**
   * A hidden deck for one optimization's candidate versions (archived, kind 'optimizer'), so they
   * stay out of the deck list and collection allocation.
   */
  createOptimizerDeck(name: string, description: string): DeckRow {
    const id = randomUUID();
    const now = nowIso();
    this.db.run(
      `INSERT INTO decks (id, name, description, tags, source, archived, kind, created_at, updated_at)
       VALUES ($id, $name, $description, '[]', 'optimizer', 1, 'optimizer', $now, $now)`,
      { id, name, description, now },
    );
    return this.getDeck(id)!;
  }

  /**
   * Adds a candidate version to an optimizer deck, reusing an existing version with the same
   * content. The parent is the version the candidate was derived from (usually in another deck).
   */
  addCandidateVersion(deckId: string, list: DeckList, parentVersionId: string, notes: string): DeckVersionRow {
    return this.db.transaction(() => {
      const hash = contentHash(list);
      const existing = this.db.get<VersionDb>('SELECT * FROM deck_versions WHERE deck_id = $deckId AND content_hash = $hash', { deckId, hash });
      if (existing) return toVersion(existing);
      return this.insertVersion(deckId, list, parentVersionId, notes);
    });
  }

  /**
   * Records a new immutable version. If the content is identical to the latest version, no version
   * is created and the latest is returned with `created: false`.
   */
  addVersion(deckId: string, list: DeckList, notes?: string | null): { version: DeckVersionRow; created: boolean } {
    return this.db.transaction(() => {
      const latest = this.latestVersion(deckId);
      if (!latest) throw new Error(`deck ${deckId} not found`);
      if (latest.contentHash === contentHash(list)) {
        return { version: latest, created: false };
      }
      const version = this.insertVersion(deckId, list, latest.id, notes ?? null);
      this.db.run('UPDATE decks SET updated_at = $now WHERE id = $id', { id: deckId, now: nowIso() });
      return { version, created: true };
    });
  }

  private insertVersion(deckId: string, list: DeckList, parentId: string | null, notes: string | null): DeckVersionRow {
    const next = (this.db.get<{ n: number | null }>('SELECT MAX(version_number) AS n FROM deck_versions WHERE deck_id = $deckId', { deckId })?.n ?? 0) + 1;
    const id = randomUUID();
    const dck = serializeDck(list);
    this.db.run(
      `INSERT INTO deck_versions (id, deck_id, parent_version_id, version_number, content_hash, dck_text, main_count, sideboard_count, notes, created_at)
       VALUES ($id, $deckId, $parentId, $next, $hash, $dck, $main, $side, $notes, $now)`,
      {
        id,
        deckId,
        parentId,
        next,
        hash: contentHash(list),
        dck,
        main: countCards(list.main),
        side: countCards(list.sideboard),
        notes,
        now: nowIso(),
      },
    );
    let position = 0;
    for (const [zone, entries] of [['main', list.main], ['sideboard', list.sideboard]] as const) {
      for (const e of entries) {
        const cardId = this.cards.ensure(e.name);
        const printingId = e.setCode ? this.cards.ensurePrinting(cardId, e.setCode, e.collectorNumber) : null;
        this.db.run(
          `INSERT INTO deck_cards (id, deck_version_id, card_id, printing_id, zone, quantity, position)
           VALUES ($id, $versionId, $cardId, $printingId, $zone, $quantity, $position)`,
          { id: randomUUID(), versionId: id, cardId, printingId, zone, quantity: e.quantity, position: position++ },
        );
      }
    }
    return this.getVersion(id)!;
  }

  /** Stores Forge's verdict on a version (validation is metadata, not content). */
  setValidation(versionId: string, validation: DeckValidation, engineCommit: string): void {
    this.db.run('UPDATE deck_versions SET validation_json = $v, validated_engine_commit = $c WHERE id = $id', {
      id: versionId,
      v: JSON.stringify(validation),
      c: engineCommit,
    });
  }

  updateMeta(deckId: string, meta: { name?: string; description?: string | null; archetype?: string | null; tags?: string[] }): DeckRow {
    const current = this.getDeck(deckId);
    if (!current) throw new Error(`deck ${deckId} not found`);
    this.db.run(
      `UPDATE decks SET name = $name, description = $description, archetype = $archetype, tags = $tags, updated_at = $now WHERE id = $id`,
      {
        id: deckId,
        name: meta.name ?? current.name,
        description: meta.description === undefined ? current.description : meta.description,
        archetype: meta.archetype === undefined ? current.archetype : meta.archetype,
        tags: JSON.stringify(meta.tags ?? current.tags),
        now: nowIso(),
      },
    );
    return this.getDeck(deckId)!;
  }

  setArchived(deckId: string, archived: boolean): void {
    this.db.run('UPDATE decks SET archived = $a, updated_at = $now WHERE id = $id', { id: deckId, a: archived, now: nowIso() });
  }

  /** Copies a version into a new deck (branching). */
  duplicate(versionId: string, name: string) {
    const v = this.getVersion(versionId);
    if (!v) throw new Error(`version ${versionId} not found`);
    const source = this.getDeck(v.deckId)!;
    const list = { ...parseDck(v.dckText), name };
    return this.create(list, {
      name,
      description: source.description ?? undefined,
      archetype: source.archetype ?? undefined,
      tags: source.tags,
      source: `${source.name} v${v.versionNumber}`,
    });
  }

  getDeck(id: string): DeckRow | undefined {
    const r = this.db.get<DeckDb>('SELECT * FROM decks WHERE id = $id', { id });
    return r ? toDeck(r) : undefined;
  }

  list(includeArchived = false): DeckSummary[] {
    const rows = this.db.all<DeckDb & { version_count: number; v_id: string; v_number: number; v_main: number; v_side: number; v_created: string; v_validation: string | null }>(
      `SELECT d.*, (SELECT COUNT(*) FROM deck_versions x WHERE x.deck_id = d.id) AS version_count,
              v.id AS v_id, v.version_number AS v_number, v.main_count AS v_main, v.sideboard_count AS v_side,
              v.created_at AS v_created, v.validation_json AS v_validation
         FROM decks d
         JOIN deck_versions v ON v.deck_id = d.id
          AND v.version_number = (SELECT MAX(version_number) FROM deck_versions y WHERE y.deck_id = d.id)
        WHERE ($all = 1 OR d.archived = 0) AND d.kind = 'user'
        ORDER BY d.updated_at DESC`,
      { all: includeArchived },
    );
    return rows.map((r) => ({
      ...toDeck(r),
      versionCount: r.version_count,
      latestVersion: {
        id: r.v_id,
        versionNumber: r.v_number,
        mainCount: r.v_main,
        sideboardCount: r.v_side,
        createdAt: r.v_created,
        valid: r.v_validation ? (JSON.parse(r.v_validation) as DeckValidation).valid : null,
      },
    }));
  }

  versions(deckId: string): DeckVersionRow[] {
    return this.db.all<VersionDb>('SELECT * FROM deck_versions WHERE deck_id = $deckId ORDER BY version_number DESC', { deckId }).map(toVersion);
  }

  latestVersion(deckId: string): DeckVersionRow | undefined {
    const r = this.db.get<VersionDb>('SELECT * FROM deck_versions WHERE deck_id = $deckId ORDER BY version_number DESC LIMIT 1', { deckId });
    return r ? toVersion(r) : undefined;
  }

  getVersion(id: string): DeckVersionRow | undefined {
    const r = this.db.get<VersionDb>('SELECT * FROM deck_versions WHERE id = $id', { id });
    return r ? toVersion(r) : undefined;
  }

  versionCards(versionId: string): DeckCardRow[] {
    return this.db.all<DeckCardRow>(
      `SELECT dc.zone AS zone, dc.quantity AS quantity, c.name AS name, p.set_code AS setCode,
              NULLIF(p.collector_number, '') AS collectorNumber, c.mana_cost AS manaCost, c.mana_value AS manaValue,
              c.type_line AS typeLine, c.colors AS colors
         FROM deck_cards dc
         JOIN cards c ON c.id = dc.card_id
         LEFT JOIN card_printings p ON p.id = dc.printing_id
        WHERE dc.deck_version_id = $versionId
        ORDER BY dc.position`,
      { versionId },
    );
  }

  /** Distinct card names across all versions, for metadata enrichment. */
  cardNamesNeedingMetadata(): string[] {
    return this.db.all<{ name: string }>('SELECT name FROM cards WHERE metadata_source IS NULL ORDER BY name').map((r) => r.name);
  }
}

export { cardIdFor };
