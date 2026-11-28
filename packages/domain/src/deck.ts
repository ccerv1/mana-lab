import { z } from 'zod';

/**
 * Deck list text formats. This is file-format handling only: whether a deck is legal or playable
 * is always Forge's verdict (decks.validate).
 */

export const DeckEntrySchema = z.object({
  quantity: z.number().int().positive(),
  name: z.string().min(1),
  setCode: z.string().optional(),
  collectorNumber: z.string().optional(),
});
export type DeckEntry = z.infer<typeof DeckEntrySchema>;

export const DeckListSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  main: z.array(DeckEntrySchema),
  sideboard: z.array(DeckEntrySchema),
});
export type DeckList = z.infer<typeof DeckListSchema>;

export class DeckParseError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(`line ${line}: ${message}`);
    this.name = 'DeckParseError';
  }
}

const ENTRY = /^(\d+)\s*x?\s+(.+?)\s*$/i;

/** Parses "4 Name|SET|123" (Forge .dck card line) or "4 Name" / "4x Name". */
export function parseEntry(line: string, lineNo = 0): DeckEntry {
  const m = ENTRY.exec(line.trim());
  if (!m || !m[1] || !m[2]) {
    throw new DeckParseError(`expected "<quantity> <card name>", got "${line.trim()}"`, lineNo);
  }
  const quantity = Number.parseInt(m[1], 10);
  if (quantity <= 0) {
    throw new DeckParseError('quantity must be positive', lineNo);
  }
  const [name, setCode, collectorNumber] = m[2].split('|').map((s) => s.trim());
  if (!name) {
    throw new DeckParseError('missing card name', lineNo);
  }
  return {
    quantity,
    name,
    ...(setCode ? { setCode } : {}),
    ...(collectorNumber ? { collectorNumber } : {}),
  };
}

/** Parses a Forge .dck file ([metadata] / [Main] / [Sideboard] sections). */
export function parseDck(text: string): DeckList {
  let section = '';
  let name: string | undefined;
  let description: string | undefined;
  const main: DeckEntry[] = [];
  const sideboard: DeckEntry[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    const lineNo = i + 1;
    if (!line || line.startsWith('#')) {
      return;
    }
    const header = /^\[(.+)\]$/.exec(line);
    if (header?.[1]) {
      section = header[1].toLowerCase();
      return;
    }
    if (section === 'metadata') {
      const eq = line.indexOf('=');
      if (eq > 0) {
        const key = line.slice(0, eq).trim().toLowerCase();
        const value = line.slice(eq + 1).trim();
        if (key === 'name') name = value;
        if (key === 'description') description = value;
      }
      return;
    }
    if (section === 'main') {
      main.push(parseEntry(line, lineNo));
    } else if (section === 'sideboard') {
      sideboard.push(parseEntry(line, lineNo));
    }
    // other sections (commander, planes, ...) are outside the initial scope and ignored
  });
  if (!name) {
    throw new DeckParseError('missing [metadata] Name=', 0);
  }
  return { name, ...(description ? { description } : {}), main, sideboard };
}

/** Parses a plain text list. A line "Sideboard" (or a blank line after main cards) starts the sideboard. */
export function parsePlainList(text: string, name: string): DeckList {
  const main: DeckEntry[] = [];
  const sideboard: DeckEntry[] = [];
  let target = main;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('//') || line.startsWith('#')) {
      if (!line && main.length > 0) target = sideboard;
      return;
    }
    if (/^sideboard:?$/i.test(line)) {
      target = sideboard;
      return;
    }
    if (/^(deck|main(board)?):?$/i.test(line)) {
      return;
    }
    target.push(parseEntry(line, i + 1));
  });
  return { name, main, sideboard };
}

function entryLine(e: DeckEntry): string {
  const parts = [e.name];
  if (e.setCode) parts.push(e.setCode);
  if (e.setCode && e.collectorNumber) parts.push(e.collectorNumber);
  return `${e.quantity} ${parts.join('|')}`;
}

/** Serializes to Forge's .dck format. */
export function serializeDck(deck: DeckList): string {
  const out = ['[metadata]', `Name=${deck.name}`];
  if (deck.description) out.push(`Description=${deck.description.replace(/\r?\n/g, ' ')}`);
  out.push('[Main]', ...deck.main.map(entryLine), '[Sideboard]', ...deck.sideboard.map(entryLine));
  return `${out.join('\n')}\n`;
}

export function countCards(entries: readonly DeckEntry[]): number {
  return entries.reduce((n, e) => n + e.quantity, 0);
}

/**
 * Canonical, order-independent representation of a deck's card content, used to derive
 * deck_versions.content_hash. Same cards and printings => same key.
 */
export function deckContentKey(deck: DeckList): string {
  const norm = (zone: string, entries: readonly DeckEntry[]) => {
    const merged = new Map<string, number>();
    for (const e of entries) {
      const k = `${zone}|${e.name.toLowerCase()}|${(e.setCode ?? '').toUpperCase()}|${e.collectorNumber ?? ''}`;
      merged.set(k, (merged.get(k) ?? 0) + e.quantity);
    }
    return [...merged.entries()].map(([k, q]) => `${q}x${k}`);
  };
  return [...norm('main', deck.main), ...norm('side', deck.sideboard)].sort().join('\n');
}
