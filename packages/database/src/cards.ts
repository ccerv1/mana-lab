import type { CardResolution } from '@mana-lab/domain';
import { nowIso, type Database } from './db.js';

/** Stable card id from the card name (case-insensitive, whitespace-normalized). */
export function cardIdFor(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export interface CardRow {
  id: string;
  name: string;
  manaCost: string | null;
  manaValue: number | null;
  colors: string | null;
  typeLine: string | null;
  oracleText: string | null;
  forgeName: string | null;
  forgeSupported: boolean | null;
  metadataSource: string | null;
}

export class CardRepository {
  constructor(private readonly db: Database) {}

  /** Inserts a placeholder row for a card name if unknown; returns the card id. */
  ensure(name: string): string {
    const id = cardIdFor(name);
    this.db.run('INSERT OR IGNORE INTO cards (id, name, updated_at) VALUES ($id, $name, $now)', { id, name: name.trim(), now: nowIso() });
    return id;
  }

  ensurePrinting(cardId: string, setCode: string, collectorNumber?: string): string {
    const cn = collectorNumber ?? '';
    const id = `${cardId}|${setCode.toUpperCase()}|${cn}`;
    this.db.run(
      `INSERT OR IGNORE INTO card_printings (id, card_id, set_code, collector_number) VALUES ($id, $cardId, $set, $cn)`,
      { id, cardId, set: setCode.toUpperCase(), cn },
    );
    return id;
  }

  /** Applies descriptive metadata reported by Forge (never used for rules). */
  applyForgeResolutions(resolutions: readonly CardResolution[]): number {
    let n = 0;
    this.db.transaction(() => {
      for (const r of resolutions) {
        const id = cardIdFor(r.query);
        const changed = this.db.run(
          `UPDATE cards SET forge_name = $forgeName, forge_supported = $supported, mana_cost = $manaCost,
                  mana_value = $manaValue, colors = $colors, type_line = $typeLine, oracle_text = $oracleText,
                  metadata_source = 'forge', updated_at = $now
            WHERE id = $id`,
          {
            id,
            forgeName: r.found ? (r.forgeName ?? null) : null,
            supported: r.found ? (r.supported ?? null) : false,
            manaCost: r.manaCost ?? null,
            manaValue: r.manaValue ?? null,
            colors: r.colors ?? null,
            typeLine: r.typeLine ?? null,
            oracleText: r.oracleText ?? null,
            now: nowIso(),
          },
        );
        n += changed.changes;
      }
    });
    return n;
  }

  get(name: string): CardRow | undefined {
    return this.db.get<CardRow>(
      `SELECT id, name, mana_cost AS manaCost, mana_value AS manaValue, colors, type_line AS typeLine,
              oracle_text AS oracleText, forge_name AS forgeName, forge_supported AS forgeSupported,
              metadata_source AS metadataSource
         FROM cards WHERE id = $id`,
      { id: cardIdFor(name) },
    );
  }

  count(): number {
    return this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM cards')?.n ?? 0;
  }
}
