import type { DeckCardInfo } from '@mana-lab/analytics';
import { deckContentKey, serializeDck, type DeckList } from '@mana-lab/domain';
import type { CardSummary, DeckCardRow } from '../../../shared/api';

/** One line of a deck being edited (or of a stored version). */
export interface DraftLine {
  name: string;
  quantity: number;
  zone: 'main' | 'sideboard';
  setCode?: string;
  collectorNumber?: string;
}

export function linesFromVersion(cards: readonly DeckCardRow[]): DraftLine[] {
  return cards.map((c) => ({
    name: c.name,
    quantity: c.quantity,
    zone: c.zone,
    ...(c.setCode ? { setCode: c.setCode } : {}),
    ...(c.collectorNumber ? { collectorNumber: c.collectorNumber } : {}),
  }));
}

export function lineKey(l: Pick<DraftLine, 'name' | 'zone' | 'setCode' | 'collectorNumber'>): string {
  return `${l.zone}|${l.name.toLowerCase()}|${l.setCode ?? ''}|${l.collectorNumber ?? ''}`;
}

export function toDeckList(name: string, lines: readonly DraftLine[]): DeckList {
  const entry = (l: DraftLine) => ({
    quantity: l.quantity,
    name: l.name,
    ...(l.setCode ? { setCode: l.setCode } : {}),
    ...(l.setCode && l.collectorNumber ? { collectorNumber: l.collectorNumber } : {}),
  });
  return {
    name,
    main: lines.filter((l) => l.zone === 'main' && l.quantity > 0).map(entry),
    sideboard: lines.filter((l) => l.zone === 'sideboard' && l.quantity > 0).map(entry),
  };
}

export const draftText = (name: string, lines: readonly DraftLine[]) => serializeDck(toDeckList(name, lines));
export const draftKey = (lines: readonly DraftLine[]) => deckContentKey(toDeckList('x', lines));

/** Joins deck lines with catalog metadata for the descriptive analysis in @mana-lab/analytics. */
export function deckInfo(lines: readonly DraftLine[], lookup: Record<string, CardSummary> | undefined): DeckCardInfo[] {
  return lines
    .filter((l) => l.quantity > 0)
    .map((l) => {
      const c = lookup?.[l.name];
      return {
        name: l.name,
        quantity: l.quantity,
        zone: l.zone,
        known: !!c,
        manaValue: c?.manaValue ?? null,
        manaCost: c?.manaCost ?? null,
        typeLine: c?.typeLine ?? null,
        isLand: c?.isLand ?? false,
        isBasicLand: c?.isBasicLand ?? false,
        isCreature: c?.isCreature ?? false,
        mana: c?.mana ?? null,
        roles: c?.roles ?? [],
        copyLimit: c?.copyLimit ?? null,
        setCodes: c?.setCodes ?? [],
      };
    });
}

/** Display grouping by Forge's type line. */
export function groupOf(typeLine: string | null | undefined, zone: 'main' | 'sideboard'): string {
  if (zone === 'sideboard') return 'Sideboard';
  const t = typeLine ?? '';
  if (!t) return 'Cards';
  if (/\bLand\b/.test(t)) return 'Lands';
  if (/\bCreature\b/.test(t)) return 'Creatures';
  if (/\bArtifact\b/.test(t)) return 'Artifacts';
  if (/\bEnchantment\b/.test(t)) return 'Enchantments';
  if (/\b(Instant|Sorcery)\b/.test(t)) return 'Instants and sorceries';
  return 'Other';
}

export const GROUP_ORDER = ['Creatures', 'Instants and sorceries', 'Enchantments', 'Artifacts', 'Other', 'Cards', 'Lands', 'Sideboard'];
