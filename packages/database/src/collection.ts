import { randomUUID } from 'node:crypto';
import type { CollectionRow, ExportRow } from '@mana-lab/card-data';
import { ALLOCATION_CTE } from './catalog.js';
import { cardIdFor } from './cards.js';
import { nowIso, type Database } from './db.js';

export interface CollectionEntryRow {
  id: string;
  printingId: string;
  cardId: string;
  name: string;
  setCode: string;
  setName: string | null;
  scryfallSet: string | null;
  collectorNumber: string;
  rarity: string | null;
  quantity: number;
  condition: string | null;
  location: string | null;
  notes: string | null;
  typeLine: string | null;
  manaCost: string | null;
  updatedAt: string;
}

export interface CollectionSummary {
  entries: number;
  totalCards: number;
  uniqueCards: number;
  sets: number;
  locations: string[];
  conflicts: number;
}

/** A card whose copies needed by active decks exceed the copies owned (spec 2.2). */
export interface AllocationConflict {
  cardId: string;
  name: string;
  owned: number;
  required: number;
  decks: Array<{ deckId: string; deckName: string; quantity: number }>;
}

export interface DeckAvailabilityLine {
  name: string;
  needed: number;
  owned: number;
  /** Copies the other active decks also need. */
  neededElsewhere: number;
  otherDecks: Array<{ deckId: string; deckName: string; quantity: number }>;
  /** Copies missing for this deck alone. */
  missing: number;
  /** Owned copies cover this deck alone but not every deck using the card. */
  sharedConflict: boolean;
}

/** An entry exactly as stored, so a removal can be undone. */
export interface StoredEntry {
  id: string;
  printingId: string;
  quantity: number;
  condition: string | null;
  location: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LocationSummary {
  /** Null for entries without a location. */
  location: string | null;
  entries: number;
  cards: number;
}

export interface ImportOutcome {
  added: number;
  cards: number;
  errors: Array<{ line: number; message: string }>;
}

const ENTRY_SELECT = `
  SELECT e.id, e.printing_id AS printingId, c.id AS cardId, c.name, p.set_code AS setCode, s.name AS setName,
         COALESCE(s.scryfall_code, lower(p.set_code)) AS scryfallSet, p.collector_number AS collectorNumber, p.rarity,
         e.quantity, e.condition, e.location, e.notes, c.type_line AS typeLine, c.mana_cost AS manaCost, e.updated_at AS updatedAt
    FROM collection_entries e
    JOIN card_printings p ON p.id = e.printing_id
    JOIN cards c ON c.id = p.card_id
    LEFT JOIN card_sets s ON s.code = p.set_code`;

/**
 * The physical collection: inventory entries per printing, imports, exports, and how the cards
 * are spread over the decks being kept (allocation).
 */
export class CollectionRepository {
  constructor(private readonly db: Database) {}

  /**
   * Finds the printing for a card name with an optional set and collector number.
   * Without a set the copy is recorded as "printing not recorded" (set '*').
   */
  resolvePrinting(name: string, setCode?: string, collectorNumber?: string): { printingId: string; cardId: string; name: string } | { error: string } {
    const card = this.db.get<{ id: string; name: string }>('SELECT id, name FROM cards WHERE id = $id AND in_catalog = 1', { id: cardIdFor(name) });
    if (!card) return { error: `unknown card "${name}"` };
    if (!setCode) {
      const id = `${card.id}|*|`;
      this.db.run("INSERT OR IGNORE INTO card_printings (id, card_id, set_code, collector_number) VALUES ($id, $cardId, '*', '')", { id, cardId: card.id });
      return { printingId: id, cardId: card.id, name: card.name };
    }
    const set = setCode.toUpperCase();
    const printing = collectorNumber
      ? this.db.get<{ id: string }>('SELECT id FROM card_printings WHERE card_id = $cardId AND set_code = $set AND collector_number = $cn', { cardId: card.id, set, cn: collectorNumber })
      : this.db.get<{ id: string }>(
          'SELECT id FROM card_printings WHERE card_id = $cardId AND set_code = $set ORDER BY in_catalog DESC, CAST(collector_number AS INTEGER) LIMIT 1',
          { cardId: card.id, set },
        );
    if (!printing) {
      const inSet = this.db
        .all<{ cn: string }>("SELECT collector_number AS cn FROM card_printings WHERE card_id = $cardId AND set_code = $set AND in_catalog = 1 AND collector_number <> '' ORDER BY CAST(collector_number AS INTEGER)", { cardId: card.id, set })
        .map((r) => `#${r.cn}`);
      const hint = inSet.length ? ` (Forge lists ${set} ${inSet.join(', ')})` : '';
      return { error: `${card.name} has no printing ${set}${collectorNumber ? ` #${collectorNumber}` : ''}${hint}` };
    }
    return { printingId: printing.id, cardId: card.id, name: card.name };
  }

  /** Adds copies; merges into an existing entry with the same printing, condition and location. */
  add(input: { printingId: string; quantity: number; condition?: string | null; location?: string | null; notes?: string | null }): string {
    if (!Number.isInteger(input.quantity) || input.quantity < 1) throw new Error('quantity must be a positive whole number');
    return this.db.transaction(() => {
      const existing = this.db.get<{ id: string }>(
        `SELECT id FROM collection_entries WHERE printing_id = $p AND COALESCE(condition, '') = $cond AND COALESCE(location, '') = $loc`,
        { p: input.printingId, cond: input.condition ?? '', loc: input.location ?? '' },
      );
      const now = nowIso();
      if (existing) {
        this.db.run('UPDATE collection_entries SET quantity = quantity + $q, updated_at = $now WHERE id = $id', { id: existing.id, q: input.quantity, now });
        return existing.id;
      }
      const id = randomUUID();
      this.db.run(
        `INSERT INTO collection_entries (id, printing_id, quantity, condition, location, notes, created_at, updated_at)
         VALUES ($id, $p, $q, $cond, $loc, $notes, $now, $now)`,
        { id, p: input.printingId, q: input.quantity, cond: input.condition || null, loc: input.location || null, notes: input.notes || null, now },
      );
      return id;
    });
  }

  /** Edits an entry; a quantity of 0 removes it. Moving to another printing is allowed. */
  update(id: string, patch: { quantity?: number; condition?: string | null; location?: string | null; notes?: string | null; printingId?: string }): void {
    const current = this.db.get<{ id: string }>('SELECT id FROM collection_entries WHERE id = $id', { id });
    if (!current) throw new Error('collection entry not found');
    if (patch.quantity !== undefined && (!Number.isInteger(patch.quantity) || patch.quantity < 0)) throw new Error('quantity must be zero or more');
    if (patch.quantity === 0) {
      this.remove(id);
      return;
    }
    this.db.run(
      `UPDATE collection_entries SET
          quantity = COALESCE($q, quantity),
          condition = CASE WHEN $setCond = 1 THEN $cond ELSE condition END,
          location = CASE WHEN $setLoc = 1 THEN $loc ELSE location END,
          notes = CASE WHEN $setNotes = 1 THEN $notes ELSE notes END,
          printing_id = COALESCE($printingId, printing_id),
          updated_at = $now
        WHERE id = $id`,
      {
        id,
        q: patch.quantity ?? null,
        setCond: patch.condition !== undefined,
        cond: patch.condition || null,
        setLoc: patch.location !== undefined,
        loc: patch.location || null,
        setNotes: patch.notes !== undefined,
        notes: patch.notes || null,
        printingId: patch.printingId ?? null,
        now: nowIso(),
      },
    );
  }

  remove(id: string): void {
    this.db.run('DELETE FROM collection_entries WHERE id = $id', { id });
  }

  /** Removes entries and returns them as they were, so the removal can be undone. */
  removeMany(ids: readonly string[]): StoredEntry[] {
    return this.db.transaction(() => {
      const removed: StoredEntry[] = [];
      for (const id of new Set(ids)) {
        const e = this.db.get<StoredEntry>(
          `SELECT id, printing_id AS printingId, quantity, condition, location, notes, created_at AS createdAt, updated_at AS updatedAt
             FROM collection_entries WHERE id = $id`,
          { id },
        );
        if (!e) continue;
        this.db.run('DELETE FROM collection_entries WHERE id = $id', { id });
        removed.push(e);
      }
      return removed;
    });
  }

  /** Undo of removeMany: puts the entries back (merging into an identical entry added since). */
  restore(entries: readonly StoredEntry[]): void {
    this.db.transaction(() => {
      for (const e of entries) {
        const same = this.db.get<{ id: string }>(
          `SELECT id FROM collection_entries WHERE printing_id = $p AND COALESCE(condition, '') = $cond AND COALESCE(location, '') = $loc`,
          { p: e.printingId, cond: e.condition ?? '', loc: e.location ?? '' },
        );
        if (same) {
          this.db.run('UPDATE collection_entries SET quantity = quantity + $q, updated_at = $now WHERE id = $id', { id: same.id, q: e.quantity, now: nowIso() });
        } else {
          this.db.run(
            `INSERT INTO collection_entries (id, printing_id, quantity, condition, location, notes, created_at, updated_at)
             VALUES ($id, $p, $q, $cond, $loc, $notes, $created, $updated)`,
            { id: e.id, p: e.printingId, q: e.quantity, cond: e.condition, loc: e.location, notes: e.notes, created: e.createdAt, updated: e.updatedAt },
          );
        }
      }
    });
  }

  /**
   * Moves or re-grades several entries. Entries that end up with the same printing, condition and
   * location as another entry merge into it (as adding cards does). Returns the entries changed.
   */
  updateMany(ids: readonly string[], patch: { location?: string | null; condition?: string | null }): number {
    return this.db.transaction(() => {
      let changed = 0;
      for (const id of new Set(ids)) {
        const e = this.db.get<{ printingId: string; quantity: number; condition: string | null; location: string | null }>(
          'SELECT printing_id AS printingId, quantity, condition, location FROM collection_entries WHERE id = $id',
          { id },
        );
        if (!e) continue;
        const condition = patch.condition !== undefined ? patch.condition || null : e.condition;
        const location = patch.location !== undefined ? patch.location?.trim() || null : e.location;
        const twin = this.db.get<{ id: string }>(
          `SELECT id FROM collection_entries WHERE id <> $id AND printing_id = $p AND COALESCE(condition, '') = $cond AND COALESCE(location, '') = $loc`,
          { id, p: e.printingId, cond: condition ?? '', loc: location ?? '' },
        );
        const now = nowIso();
        if (twin) {
          this.db.run('UPDATE collection_entries SET quantity = quantity + $q, updated_at = $now WHERE id = $twin', { twin: twin.id, q: e.quantity, now });
          this.db.run('DELETE FROM collection_entries WHERE id = $id', { id });
        } else {
          this.db.run('UPDATE collection_entries SET condition = $cond, location = $loc, updated_at = $now WHERE id = $id', { id, cond: condition, loc: location, now });
        }
        changed++;
      }
      return changed;
    });
  }

  /** Where the cards are: entries and card counts per location. */
  locationSummary(): LocationSummary[] {
    return this.db.all<LocationSummary>(
      `SELECT location, COUNT(*) AS entries, SUM(quantity) AS cards FROM collection_entries
        GROUP BY location ORDER BY location IS NULL, location`,
    );
  }

  entries(filter: { text?: string; location?: string; setCode?: string; cardName?: string; limit?: number; offset?: number } = {}): { total: number; rows: CollectionEntryRow[] } {
    const where = ['1 = 1'];
    const params: Record<string, string | number> = {};
    if (filter.text?.trim()) {
      where.push("(c.name LIKE $text OR COALESCE(e.location, '') LIKE $text OR COALESCE(e.notes, '') LIKE $text)");
      params.text = `%${filter.text.trim().replace(/[%_]/g, '')}%`;
    }
    if (filter.location) {
      where.push('e.location = $location');
      params.location = filter.location;
    }
    if (filter.setCode) {
      where.push('p.set_code = $set');
      params.set = filter.setCode.toUpperCase();
    }
    if (filter.cardName) {
      where.push('c.id = $cardId');
      params.cardId = cardIdFor(filter.cardName);
    }
    const base = `${ENTRY_SELECT} WHERE ${where.join(' AND ')}`;
    const total = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM (${base})`, params)?.n ?? 0;
    const rows = this.db.all<CollectionEntryRow>(`${base} ORDER BY c.name, s.release_date, p.collector_number LIMIT $limit OFFSET $offset`, {
      ...params,
      limit: Math.min(1000, filter.limit ?? 200),
      offset: filter.offset ?? 0,
    });
    return { total, rows };
  }

  summary(): CollectionSummary {
    const totals = this.db.get<{ entries: number; total: number | null; unique: number; sets: number }>(
      `SELECT COUNT(*) AS entries, SUM(e.quantity) AS total, COUNT(DISTINCT p.card_id) AS "unique",
              COUNT(DISTINCT CASE WHEN p.set_code <> '*' THEN p.set_code END) AS sets
         FROM collection_entries e JOIN card_printings p ON p.id = e.printing_id`,
    );
    const locations = this.db
      .all<{ location: string }>("SELECT DISTINCT location FROM collection_entries WHERE location IS NOT NULL AND location <> '' ORDER BY location")
      .map((r) => r.location);
    return {
      entries: totals?.entries ?? 0,
      totalCards: totals?.total ?? 0,
      uniqueCards: totals?.unique ?? 0,
      sets: totals?.sets ?? 0,
      locations,
      conflicts: this.conflicts().length,
    };
  }

  /** Resolves and adds parsed rows. Unknown cards or printings are reported, not guessed. */
  importRows(rows: readonly CollectionRow[], defaults: { location?: string; condition?: string } = {}): ImportOutcome {
    const errors: ImportOutcome['errors'] = [];
    let added = 0;
    const cards = new Set<string>();
    this.db.transaction(() => {
      for (const r of rows) {
        if (r.quantity === 0) continue;
        const resolved = this.resolvePrinting(r.name, r.setCode, r.collectorNumber);
        if ('error' in resolved) {
          errors.push({ line: r.line, message: resolved.error });
          continue;
        }
        this.add({
          printingId: resolved.printingId,
          quantity: r.quantity,
          condition: r.condition ?? defaults.condition ?? null,
          location: r.location ?? defaults.location ?? null,
          notes: [r.notes, r.foil ? 'foil' : null].filter(Boolean).join('; ') || null,
        });
        added += r.quantity;
        cards.add(resolved.cardId);
      }
    });
    return { added, cards: cards.size, errors };
  }

  exportRows(): ExportRow[] {
    return this.db.all<ExportRow>(
      `SELECT e.quantity, c.name, p.set_code AS setCode, s.name AS setName, NULLIF(p.collector_number, '') AS collectorNumber, p.rarity,
              e.condition, e.location, e.notes
         FROM collection_entries e JOIN card_printings p ON p.id = e.printing_id JOIN cards c ON c.id = p.card_id
         LEFT JOIN card_sets s ON s.code = p.set_code
        ORDER BY c.name, s.release_date, p.collector_number`,
    );
  }

  /**
   * Printings shown for the user's active decks (latest versions) and collection, as image
   * requests use them (Scryfall set code, collector number; none when the printing is unknown).
   */
  imagePrintings(): Array<{ name: string; scryfallSet: string | null; collectorNumber: string | null }> {
    const ref = `CASE WHEN p.set_code IS NULL OR p.set_code = '*' THEN NULL ELSE COALESCE(s.scryfall_code, lower(p.set_code)) END AS scryfallSet,
                 CASE WHEN p.set_code IS NULL OR p.set_code = '*' THEN NULL ELSE NULLIF(p.collector_number, '') END AS collectorNumber`;
    return this.db.all(
      `WITH ${ALLOCATION_CTE}
       SELECT DISTINCT c.name AS name, ${ref}
         FROM deck_cards dc JOIN latest l ON l.version_id = dc.deck_version_id JOIN cards c ON c.id = dc.card_id
         LEFT JOIN card_printings p ON p.id = dc.printing_id LEFT JOIN card_sets s ON s.code = p.set_code
       UNION
       SELECT DISTINCT c.name AS name, ${ref}
         FROM collection_entries e JOIN card_printings p ON p.id = e.printing_id JOIN cards c ON c.id = p.card_id
         LEFT JOIN card_sets s ON s.code = p.set_code
        WHERE e.quantity > 0
       ORDER BY name`,
    );
  }

  /** Cards whose copies needed across all active decks exceed the copies owned. */
  conflicts(): AllocationConflict[] {
    const rows = this.db.all<{ cardId: string; name: string; owned: number; required: number }>(
      `WITH ${ALLOCATION_CTE}
       SELECT c.id AS cardId, c.name, COALESCE(o.owned, 0) AS owned, a.required
         FROM alloc a JOIN cards c ON c.id = a.card_id LEFT JOIN owned o ON o.card_id = a.card_id
        WHERE a.required > COALESCE(o.owned, 0) AND COALESCE(o.owned, 0) > 0
        ORDER BY c.name`,
    );
    return rows.map((r) => ({ ...r, decks: this.decksUsing(r.cardId) }));
  }

  private decksUsing(cardId: string, excludeDeckId?: string): Array<{ deckId: string; deckName: string; quantity: number }> {
    return this.db.all(
      `WITH ${ALLOCATION_CTE}
       SELECT d.id AS deckId, d.name AS deckName, SUM(dc.quantity) AS quantity
         FROM latest l JOIN decks d ON d.id = l.deck_id JOIN deck_cards dc ON dc.deck_version_id = l.version_id
        WHERE dc.card_id = $cardId AND d.id <> $exclude
        GROUP BY d.id ORDER BY d.name`,
      { cardId, exclude: excludeDeckId ?? '' },
    );
  }

  /**
   * Can this exact deck version be built from the collection, and which cards are contested by the
   * other active decks? Counts copies of a card in any printing.
   */
  deckAvailability(versionId: string): DeckAvailabilityLine[] {
    const deckId = this.db.get<{ deck_id: string }>('SELECT deck_id FROM deck_versions WHERE id = $id', { id: versionId })?.deck_id;
    if (!deckId) throw new Error('deck version not found');
    const cards = this.db.all<{ name: string; quantity: number }>(
      `SELECT c.name, SUM(dc.quantity) AS quantity FROM deck_cards dc JOIN cards c ON c.id = dc.card_id
        WHERE dc.deck_version_id = $v GROUP BY c.id`,
      { v: versionId },
    );
    return this.availability(cards, deckId);
  }

  /**
   * Availability of an arbitrary card list (an unsaved draft in the deck editor). The deck being
   * edited, if any, is left out of "needed elsewhere".
   */
  availability(cards: ReadonlyArray<{ name: string; quantity: number }>, deckId: string | null): DeckAvailabilityLine[] {
    const needed = new Map<string, { name: string; quantity: number }>();
    for (const c of cards) {
      const id = cardIdFor(c.name);
      const cur = needed.get(id) ?? { name: c.name, quantity: 0 };
      cur.quantity += c.quantity;
      needed.set(id, cur);
    }
    const lines: DeckAvailabilityLine[] = [];
    for (const [cardId, n] of needed) {
      const row = this.db.get<{ name: string; owned: number }>(
        `SELECT c.name, COALESCE((SELECT SUM(e.quantity) FROM collection_entries e JOIN card_printings p ON p.id = e.printing_id
                                   WHERE p.card_id = c.id), 0) AS owned
           FROM cards c WHERE c.id = $id`,
        { id: cardId },
      );
      const owned = row?.owned ?? 0;
      const otherDecks = this.decksUsing(cardId, deckId ?? undefined);
      const neededElsewhere = otherDecks.reduce((s, d) => s + d.quantity, 0);
      const missing = Math.max(0, n.quantity - owned);
      lines.push({
        name: row?.name ?? n.name,
        needed: n.quantity,
        owned,
        neededElsewhere,
        otherDecks,
        missing,
        sharedConflict: missing === 0 && n.quantity + neededElsewhere > owned,
      });
    }
    return lines.sort((a, b) => a.name.localeCompare(b.name));
  }
}
