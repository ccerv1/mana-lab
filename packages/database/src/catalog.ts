import { classifyRoles, CURATED_ROLES, effectiveRoles, type CardRole } from '@mana-lab/card-data';
import type { CardSet, CatalogCard } from '@mana-lab/domain';
import { cardIdFor } from './cards.js';
import { nowIso, type Database } from './db.js';

/** Bump when the catalog stores new fields; older catalogs are rebuilt from Forge. */
export const CATALOG_FORMAT_VERSION = 2;

export interface CatalogStatus {
  ready: boolean;
  /** Format of the stored catalog (CATALOG_FORMAT_VERSION when built by this version). */
  formatVersion: number;
  engineCommit: string | null;
  engineVersion: string | null;
  cards: number;
  printings: number;
  sets: number;
  builtAt: string | null;
}

export type OwnershipFilter = 'all' | 'owned' | 'available' | 'missing';

export interface CardSearch {
  text?: string;
  /** Where text is matched: card names (default) or names, types and rules text. */
  textIn?: 'name' | 'all';
  /** Colors (WUBRG, C for colorless) and how to match them. */
  colors?: string[];
  colorMode?: 'subset' | 'exact' | 'any';
  type?: string;
  setCode?: string;
  rarity?: string;
  manaValue?: { min?: number; max?: number };
  role?: CardRole;
  ownership?: OwnershipFilter;
  sort?: 'name' | 'manaValue' | 'owned';
  limit?: number;
  offset?: number;
}

export interface CatalogCardRow {
  id: string;
  name: string;
  manaCost: string | null;
  manaValue: number | null;
  colors: string;
  typeLine: string | null;
  oracleText: string | null;
  power: string | null;
  toughness: string | null;
  isLand: boolean;
  owned: number;
  required: number;
}

export interface CardSummary extends CatalogCardRow {
  isBasicLand: boolean;
  isCreature: boolean;
  colorIdentity: string;
  mana: { produces: string; tapAbility: boolean; ritual: boolean; conditional: boolean };
  copyLimit: string | null;
  /** False when Forge marks the card as one its AI cannot play well; null when unknown. */
  aiPlayable: boolean | null;
  roles: CardRole[];
  /** Sets the card was printed in (for house rules such as allowed sets). */
  setCodes: string[];
}

export interface OptimizerCardRow extends CardSummary {
  /** Copies the latest versions of the user's other active decks use. */
  neededElsewhere: number;
}

export interface PrintingRow {
  id: string;
  setCode: string;
  setName: string | null;
  scryfallSet: string | null;
  releaseDate: string | null;
  collectorNumber: string;
  rarity: string | null;
  artist: string | null;
  owned: number;
}

export interface CardDetail extends CardSummary {
  faces: CatalogCard['faces'];
  apis: string[];
  keywords: string[];
  printings: PrintingRow[];
  roleSources: { rules: string[]; curated: string[]; overrides: Array<{ role: string; present: boolean }> };
  decks: Array<{ deckId: string; deckName: string; versionNumber: number; quantity: number }>;
}

interface CardDb {
  id: string;
  name: string;
  mana_cost: string | null;
  mana_value: number | null;
  colors: string | null;
  color_identity: string | null;
  type_line: string | null;
  oracle_text: string | null;
  power: string | null;
  toughness: string | null;
  is_land: number | null;
  is_basic_land: number | null;
  is_creature: number | null;
  faces: string | null;
  apis: string | null;
  keywords: string | null;
  mana_produces: string | null;
  mana_tap: number | null;
  mana_ritual: number | null;
  mana_conditional: number | null;
  copy_limit: string | null;
  ai_playable: number | null;
  owned: number;
  required: number;
}

/** Copies needed by the latest version of every active (non-archived) deck, per card. */
export const ALLOCATION_CTE = `
latest AS (
  SELECT v.id AS version_id, v.deck_id FROM deck_versions v JOIN decks d ON d.id = v.deck_id
   WHERE d.archived = 0 AND d.kind = 'user' AND v.version_number = (SELECT MAX(x.version_number) FROM deck_versions x WHERE x.deck_id = v.deck_id)
),
alloc AS (
  SELECT dc.card_id, SUM(dc.quantity) AS required FROM deck_cards dc JOIN latest l ON l.version_id = dc.deck_version_id GROUP BY dc.card_id
),
owned AS (
  SELECT p.card_id, SUM(e.quantity) AS owned FROM collection_entries e JOIN card_printings p ON p.id = e.printing_id GROUP BY p.card_id
)`;

const SELECT_CARD = `c.id, c.name, c.mana_cost, c.mana_value, c.colors, c.color_identity, c.type_line, c.oracle_text, c.power, c.toughness,
  c.is_land, c.is_basic_land, c.is_creature, c.faces, c.apis, c.keywords, c.mana_produces, c.mana_tap, c.mana_ritual, c.mana_conditional,
  c.copy_limit, c.ai_playable, COALESCE(o.owned, 0) AS owned, COALESCE(a.required, 0) AS required`;

function toRow(r: CardDb): CatalogCardRow {
  return {
    id: r.id,
    name: r.name,
    manaCost: r.mana_cost,
    manaValue: r.mana_value,
    colors: r.colors ?? '',
    typeLine: r.type_line,
    oracleText: r.oracle_text,
    power: r.power,
    toughness: r.toughness,
    isLand: r.is_land === 1,
    owned: r.owned,
    required: r.required,
  };
}

/** Builds an FTS5 query from free text: every word must match (as a prefix). */
export function ftsQuery(text: string, column?: string): string | null {
  const words = text
    .normalize('NFC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0)
    .slice(0, 8);
  if (words.length === 0) return null;
  return words.map((w) => `${column ? `${column} : ` : ''}"${w.replace(/"/g, '')}"*`).join(' AND ');
}

/**
 * The local card catalog exported from Forge (cards, printings, sets), with search and the
 * collection/deck context needed by the deck builder.
 */
export class CatalogRepository {
  constructor(private readonly db: Database) {}

  status(): CatalogStatus {
    const meta = this.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'catalog'");
    const m = meta ? (JSON.parse(meta.value) as Partial<CatalogStatus>) : {};
    return {
      ready: !!m.engineCommit,
      formatVersion: m.formatVersion ?? 1,
      engineCommit: m.engineCommit ?? null,
      engineVersion: m.engineVersion ?? null,
      cards: m.cards ?? 0,
      printings: m.printings ?? 0,
      sets: m.sets ?? 0,
      builtAt: m.builtAt ?? null,
    };
  }

  /** Marks the existing catalog as stale before a rebuild (cards Forge dropped stay out of search). */
  beginImport(): void {
    this.db.transaction(() => {
      this.db.run('UPDATE cards SET in_catalog = 0');
      this.db.run('UPDATE card_printings SET in_catalog = 0');
      this.db.run("DELETE FROM card_roles WHERE source IN ('rules', 'curated')");
    });
  }

  importSets(sets: readonly CardSet[]): void {
    this.db.transaction(() => {
      for (const s of sets) {
        this.db.run(
          `INSERT INTO card_sets (code, name, release_date, type, scryfall_code) VALUES ($code, $name, $date, $type, $scry)
           ON CONFLICT(code) DO UPDATE SET name = excluded.name, release_date = excluded.release_date, type = excluded.type, scryfall_code = excluded.scryfall_code`,
          { code: s.code, name: s.name, date: s.releaseDate, type: s.type, scry: s.scryfallCode },
        );
      }
    });
  }

  importPage(cards: readonly CatalogCard[]): number {
    let printings = 0;
    const now = nowIso();
    this.db.transaction(() => {
      for (const c of cards) {
        const id = cardIdFor(c.name);
        this.db.run(
          `INSERT INTO cards (id, name, mana_cost, mana_value, colors, color_identity, type_line, oracle_text, power, toughness, layout,
                              is_land, is_basic_land, is_creature, faces, apis, keywords, mana_produces, mana_tap, mana_ritual,
                              mana_conditional, copy_limit, ai_playable, forge_name, forge_supported, metadata_source, in_catalog, updated_at)
           VALUES ($id, $name, $cost, $mv, $colors, $ci, $type, $text, $power, $tough, $layout, $land, $basic, $creature, $faces, $apis,
                   $keywords, $produces, $tap, $ritual, $conditional, $copyLimit, $aiPlayable, $name, 1, 'forge', 1, $now)
           ON CONFLICT(id) DO UPDATE SET name = excluded.name, mana_cost = excluded.mana_cost, mana_value = excluded.mana_value,
             colors = excluded.colors, color_identity = excluded.color_identity, type_line = excluded.type_line,
             oracle_text = excluded.oracle_text, power = excluded.power, toughness = excluded.toughness, layout = excluded.layout,
             is_land = excluded.is_land, is_basic_land = excluded.is_basic_land, is_creature = excluded.is_creature,
             faces = excluded.faces, apis = excluded.apis, keywords = excluded.keywords, mana_produces = excluded.mana_produces,
             mana_tap = excluded.mana_tap, mana_ritual = excluded.mana_ritual, mana_conditional = excluded.mana_conditional,
             copy_limit = excluded.copy_limit, ai_playable = excluded.ai_playable, forge_name = excluded.forge_name, forge_supported = 1,
             metadata_source = 'forge', in_catalog = 1, updated_at = excluded.updated_at`,
          {
            id,
            name: c.name,
            cost: c.manaCost,
            mv: c.manaValue,
            colors: c.colors,
            ci: c.colorIdentity,
            type: c.typeLine,
            text: c.oracleText,
            power: c.power,
            tough: c.toughness,
            layout: c.layout,
            land: c.isLand,
            basic: c.isBasicLand,
            creature: c.isCreature,
            faces: JSON.stringify(c.faces),
            apis: JSON.stringify(c.apis),
            keywords: JSON.stringify(c.keywords),
            produces: c.mana.produces,
            tap: c.mana.tapAbility,
            ritual: c.mana.ritual,
            conditional: c.mana.conditional,
            copyLimit: c.copyLimit ?? null,
            aiPlayable: c.aiPlayable === undefined ? null : c.aiPlayable,
            now,
          },
        );
        for (const p of c.printings) {
          const cn = p.collectorNumber ?? '';
          this.db.run(
            `INSERT INTO card_printings (id, card_id, set_code, collector_number, rarity, artist, in_catalog)
             VALUES ($id, $cardId, $set, $cn, $rarity, $artist, 1)
             ON CONFLICT(id) DO UPDATE SET rarity = excluded.rarity, artist = excluded.artist, in_catalog = 1`,
            { id: `${id}|${p.setCode.toUpperCase()}|${cn}`, cardId: id, set: p.setCode.toUpperCase(), cn, rarity: p.rarity, artist: p.artist },
          );
          printings++;
        }
        for (const role of classifyRoles(c)) {
          this.db.run("INSERT OR IGNORE INTO card_roles (card_id, role, source) VALUES ($id, $role, 'rules')", { id, role });
        }
        for (const role of CURATED_ROLES[c.name] ?? []) {
          this.db.run("INSERT OR IGNORE INTO card_roles (card_id, role, source) VALUES ($id, $role, 'curated')", { id, role });
        }
      }
    });
    return printings;
  }

  finishImport(meta: { engineCommit: string; engineVersion: string }): CatalogStatus {
    this.db.raw.exec("INSERT INTO cards_fts(cards_fts) VALUES ('rebuild')");
    const count = (sql: string) => this.db.get<{ n: number }>(sql)?.n ?? 0;
    const status: CatalogStatus = {
      ready: true,
      formatVersion: CATALOG_FORMAT_VERSION,
      engineCommit: meta.engineCommit,
      engineVersion: meta.engineVersion,
      cards: count('SELECT COUNT(*) AS n FROM cards WHERE in_catalog = 1'),
      printings: count('SELECT COUNT(*) AS n FROM card_printings WHERE in_catalog = 1'),
      sets: count('SELECT COUNT(*) AS n FROM card_sets'),
      builtAt: nowIso(),
    };
    this.db.run(
      `INSERT INTO settings (key, value, updated_at) VALUES ('catalog', $v, $now)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      { v: JSON.stringify(status), now: nowIso() },
    );
    return status;
  }

  search(q: CardSearch): { total: number; rows: CatalogCardRow[] } {
    const where = ['c.in_catalog = 1'];
    const params: Record<string, string | number> = {};
    const text = q.text?.trim();
    if (text) {
      const fts = ftsQuery(text, q.textIn === 'all' ? undefined : 'name');
      if (fts) {
        where.push('c.rowid IN (SELECT rowid FROM cards_fts WHERE cards_fts MATCH $fts)');
        params.fts = fts;
      }
    }
    const colors = (q.colors ?? []).filter((x) => 'WUBRGC'.includes(x));
    if (colors.length > 0) {
      const chosen = colors.filter((x) => x !== 'C');
      const colorless = colors.includes('C');
      const others = 'WUBRG'.split('').filter((x) => !chosen.includes(x));
      const hasColor = (x: string) => `instr(COALESCE(c.colors, ''), '${x}') > 0`;
      if (q.colorMode === 'exact') {
        const exact = [...chosen.map(hasColor), ...others.map((x) => `NOT ${hasColor(x)}`)];
        where.push(colorless && chosen.length === 0 ? "COALESCE(c.colors, '') = ''" : `(${exact.join(' AND ')})`);
      } else if (q.colorMode === 'any') {
        const any = [...chosen.map(hasColor), ...(colorless ? ["COALESCE(c.colors, '') = ''"] : [])];
        where.push(`(${any.join(' OR ')})`);
      } else {
        // subset: the card's colors are within the selection; colorless cards only if C is selected
        const subset = others.map((x) => `NOT ${hasColor(x)}`);
        if (!colorless) subset.push("COALESCE(c.colors, '') <> ''");
        where.push(`(${subset.length ? subset.join(' AND ') : '1'})`);
      }
    }
    if (q.type) {
      where.push("(' ' || COALESCE(c.type_line, '') || ' ') LIKE $type");
      params.type = `% ${q.type.replace(/[%_]/g, '')} %`;
    }
    if (q.setCode) {
      where.push('EXISTS (SELECT 1 FROM card_printings p WHERE p.card_id = c.id AND p.set_code = $set AND p.in_catalog = 1)');
      params.set = q.setCode.toUpperCase();
    }
    if (q.rarity) {
      where.push('EXISTS (SELECT 1 FROM card_printings p WHERE p.card_id = c.id AND p.rarity = $rarity AND p.in_catalog = 1)');
      params.rarity = q.rarity;
    }
    if (q.manaValue?.min !== undefined) {
      where.push('c.mana_value >= $mvMin AND COALESCE(c.is_land, 0) = 0');
      params.mvMin = q.manaValue.min;
    }
    if (q.manaValue?.max !== undefined) {
      where.push('c.mana_value <= $mvMax');
      params.mvMax = q.manaValue.max;
    }
    if (q.role) {
      where.push(`((EXISTS (SELECT 1 FROM card_roles r WHERE r.card_id = c.id AND r.role = $role)
                    AND NOT EXISTS (SELECT 1 FROM card_role_overrides x WHERE x.card_id = c.id AND x.role = $role AND x.present = 0))
                   OR EXISTS (SELECT 1 FROM card_role_overrides x WHERE x.card_id = c.id AND x.role = $role AND x.present = 1))`);
      params.role = q.role;
    }
    if (q.ownership === 'owned') where.push('COALESCE(o.owned, 0) > 0');
    if (q.ownership === 'available') where.push('COALESCE(o.owned, 0) > COALESCE(a.required, 0)');
    if (q.ownership === 'missing') where.push('COALESCE(a.required, 0) > COALESCE(o.owned, 0)');
    const order =
      q.sort === 'manaValue' ? 'COALESCE(c.is_land, 0), c.mana_value, c.name' : q.sort === 'owned' ? 'owned DESC, c.name' : 'c.name';
    const base = `WITH ${ALLOCATION_CTE}
      SELECT ${SELECT_CARD} FROM cards c LEFT JOIN owned o ON o.card_id = c.id LEFT JOIN alloc a ON a.card_id = c.id
      WHERE ${where.join(' AND ')}`;
    const total = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM (${base})`, params)?.n ?? 0;
    const rows = this.db.all<CardDb>(`${base} ORDER BY ${order} LIMIT $limit OFFSET $offset`, {
      ...params,
      limit: Math.min(500, q.limit ?? 50),
      offset: q.offset ?? 0,
    });
    return { total, rows: rows.map(toRow) };
  }

  private roles(cardId: string) {
    const all = this.db.all<{ role: string; source: string }>('SELECT role, source FROM card_roles WHERE card_id = $id', { id: cardId });
    const overrides = this.db
      .all<{ role: string; present: number }>('SELECT role, present FROM card_role_overrides WHERE card_id = $id', { id: cardId })
      .map((o) => ({ role: o.role, present: o.present === 1 }));
    const rules = all.filter((r) => r.source === 'rules').map((r) => r.role);
    const curated = all.filter((r) => r.source === 'curated').map((r) => r.role);
    return { rules, curated, overrides, effective: effectiveRoles(rules, curated, overrides) };
  }

  private toSummaryBase(r: CardDb): Omit<CardSummary, 'roles' | 'setCodes'> {
    return {
      ...toRow(r),
      isBasicLand: r.is_basic_land === 1,
      isCreature: r.is_creature === 1,
      colorIdentity: r.color_identity ?? '',
      mana: {
        produces: r.mana_produces ?? '',
        tapAbility: r.mana_tap === 1,
        ritual: r.mana_ritual === 1,
        conditional: r.mana_conditional === 1,
      },
      copyLimit: r.copy_limit,
      aiPlayable: r.ai_playable === null || r.ai_playable === undefined ? null : r.ai_playable === 1,
    };
  }

  private toSummary(r: CardDb): CardSummary {
    return {
      ...this.toSummaryBase(r),
      roles: this.roles(r.id).effective,
      setCodes: this.db
        .all<{ s: string }>("SELECT DISTINCT set_code AS s FROM card_printings WHERE card_id = $id AND in_catalog = 1 ORDER BY set_code", { id: r.id })
        .map((x) => x.s),
    };
  }

  /** Metadata for a set of card names (e.g. a deck), keyed by the requested name. */
  lookup(names: readonly string[]): Record<string, CardSummary> {
    const out: Record<string, CardSummary> = {};
    for (const name of new Set(names)) {
      const r = this.db.get<CardDb>(
        `WITH ${ALLOCATION_CTE} SELECT ${SELECT_CARD} FROM cards c LEFT JOIN owned o ON o.card_id = c.id LEFT JOIN alloc a ON a.card_id = c.id WHERE c.id = $id`,
        { id: cardIdFor(name) },
      );
      if (r) out[name] = this.toSummary(r);
    }
    return out;
  }

  /**
   * Card metadata for the optimizer in one pass: named cards (e.g. a deck's) plus, optionally, every
   * owned card. `neededElsewhere` counts copies used by the latest versions of the user's other
   * active decks (not `deckId`).
   */
  optimizerCards(opts: { deckId: string; names: readonly string[]; owned: boolean; allCatalog?: boolean }): OptimizerCardRow[] {
    const ids = [...new Set(opts.names.map(cardIdFor))];
    const rows = this.db.all<CardDb & { needed_elsewhere: number }>(
      `WITH ${ALLOCATION_CTE},
       elsewhere AS (
         SELECT dc.card_id, SUM(dc.quantity) AS n FROM deck_cards dc JOIN latest l ON l.version_id = dc.deck_version_id
          WHERE l.deck_id <> $deckId GROUP BY dc.card_id
       )
       SELECT ${SELECT_CARD}, COALESCE(e.n, 0) AS needed_elsewhere
         FROM cards c LEFT JOIN owned o ON o.card_id = c.id LEFT JOIN alloc a ON a.card_id = c.id LEFT JOIN elsewhere e ON e.card_id = c.id
        WHERE c.in_catalog = 1 AND ($all = 1 OR c.id IN (SELECT value FROM json_each($ids)) OR ($owned = 1 AND COALESCE(o.owned, 0) > 0))`,
      { deckId: opts.deckId, ids: JSON.stringify(ids), owned: opts.owned, all: opts.allCatalog ?? false },
    );
    const roleRows = this.db.all<{ card_id: string; role: string; source: string }>('SELECT card_id, role, source FROM card_roles');
    const overrideRows = this.db.all<{ card_id: string; role: string; present: number }>('SELECT card_id, role, present FROM card_role_overrides');
    const setRows = this.db.all<{ card_id: string; s: string }>('SELECT DISTINCT card_id, set_code AS s FROM card_printings WHERE in_catalog = 1');
    const group = <T extends { card_id: string }>(xs: T[]) => {
      const m = new Map<string, T[]>();
      for (const x of xs) m.set(x.card_id, [...(m.get(x.card_id) ?? []), x]);
      return m;
    };
    const roles = group(roleRows);
    const overrides = group(overrideRows);
    const sets = group(setRows);
    return rows.map((r) => {
      const rr = roles.get(r.id) ?? [];
      return {
        ...this.toSummaryBase(r),
        roles: effectiveRoles(
          rr.filter((x) => x.source === 'rules').map((x) => x.role),
          rr.filter((x) => x.source === 'curated').map((x) => x.role),
          (overrides.get(r.id) ?? []).map((o) => ({ role: o.role, present: o.present === 1 })),
        ),
        setCodes: (sets.get(r.id) ?? []).map((x) => x.s).sort(),
        neededElsewhere: r.needed_elsewhere,
      };
    });
  }

  printings(cardId: string): PrintingRow[] {
    return this.db.all<PrintingRow>(
      `SELECT p.id, p.set_code AS setCode, s.name AS setName, COALESCE(s.scryfall_code, lower(p.set_code)) AS scryfallSet,
              s.release_date AS releaseDate, p.collector_number AS collectorNumber, p.rarity, p.artist,
              COALESCE((SELECT SUM(e.quantity) FROM collection_entries e WHERE e.printing_id = p.id), 0) AS owned
         FROM card_printings p LEFT JOIN card_sets s ON s.code = p.set_code
        WHERE p.card_id = $id AND (p.in_catalog = 1 OR p.set_code = '*'
              OR EXISTS (SELECT 1 FROM collection_entries e WHERE e.printing_id = p.id))
        ORDER BY CASE WHEN p.set_code = '*' THEN 0 ELSE 1 END, s.release_date, p.set_code,
                 CAST(p.collector_number AS INTEGER), p.collector_number`,
      { id: cardId },
    );
  }

  card(name: string): CardDetail | undefined {
    const id = cardIdFor(name);
    const r = this.db.get<CardDb>(
      `WITH ${ALLOCATION_CTE} SELECT ${SELECT_CARD} FROM cards c LEFT JOIN owned o ON o.card_id = c.id LEFT JOIN alloc a ON a.card_id = c.id WHERE c.id = $id`,
      { id },
    );
    if (!r) return undefined;
    const roles = this.roles(id);
    const decks = this.db.all<{ deckId: string; deckName: string; versionNumber: number; quantity: number }>(
      `WITH ${ALLOCATION_CTE}
       SELECT d.id AS deckId, d.name AS deckName, v.version_number AS versionNumber, SUM(dc.quantity) AS quantity
         FROM latest l JOIN deck_versions v ON v.id = l.version_id JOIN decks d ON d.id = l.deck_id
         JOIN deck_cards dc ON dc.deck_version_id = l.version_id
        WHERE dc.card_id = $id GROUP BY d.id ORDER BY d.name`,
      { id },
    );
    return {
      ...this.toSummary(r),
      faces: r.faces ? (JSON.parse(r.faces) as CatalogCard['faces']) : [],
      apis: r.apis ? (JSON.parse(r.apis) as string[]) : [],
      keywords: r.keywords ? (JSON.parse(r.keywords) as string[]) : [],
      printings: this.printings(id),
      roleSources: { rules: roles.rules, curated: roles.curated, overrides: roles.overrides },
      decks,
    };
  }

  /** The user's role override: true adds, false removes, null clears the override. */
  setRoleOverride(name: string, role: CardRole, present: boolean | null): void {
    const id = cardIdFor(name);
    if (present === null) {
      this.db.run('DELETE FROM card_role_overrides WHERE card_id = $id AND role = $role', { id, role });
    } else {
      this.db.run(
        `INSERT INTO card_role_overrides (card_id, role, present) VALUES ($id, $role, $present)
         ON CONFLICT(card_id, role) DO UPDATE SET present = excluded.present`,
        { id, role, present },
      );
    }
  }

  sets(): Array<{ code: string; name: string; releaseDate: string | null; type: string | null }> {
    return this.db.all(
      `SELECT code, name, release_date AS releaseDate, type FROM card_sets
        WHERE EXISTS (SELECT 1 FROM card_printings p WHERE p.set_code = card_sets.code AND p.in_catalog = 1)
        ORDER BY release_date, code`,
    );
  }
}
