/**
 * Collection import/export formats. Pure text handling; card resolution happens against the
 * local catalog afterwards.
 */

export interface CollectionRow {
  /** 1-based source line, for error messages. */
  line: number;
  quantity: number;
  name: string;
  setCode?: string;
  collectorNumber?: string;
  condition?: string;
  location?: string;
  notes?: string;
  foil?: boolean;
}

export interface ParseResult {
  rows: CollectionRow[];
  errors: Array<{ line: number; message: string }>;
  format: 'csv' | 'text';
}

/** Minimal RFC 4180 CSV parser (quotes, escaped quotes, commas/newlines in quotes). */
export function parseCsv(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const HEADER_ALIASES: Record<keyof Omit<CollectionRow, 'line'>, string[]> = {
  quantity: ['quantity', 'qty', 'count', 'amount', 'copies', 'number of copies', 'have'],
  name: ['name', 'card', 'card name', 'cardname'],
  setCode: ['set', 'set code', 'edition', 'edition code', 'setcode', 'set_code'],
  collectorNumber: ['collector number', 'collector_number', 'card number', 'number', 'cn', 'collector #', 'col #'],
  condition: ['condition', 'cond'],
  location: ['location', 'binder', 'box', 'storage', 'binder name'],
  notes: ['notes', 'note', 'comment', 'comments'],
  foil: ['foil', 'printing', 'finish'],
};

function headerIndex(header: string[]): Partial<Record<keyof Omit<CollectionRow, 'line'>, number>> {
  const norm = header.map((h) => h.trim().toLowerCase());
  const out: Partial<Record<keyof Omit<CollectionRow, 'line'>, number>> = {};
  for (const [key, aliases] of Object.entries(HEADER_ALIASES) as Array<[keyof Omit<CollectionRow, 'line'>, string[]]>) {
    const i = norm.findIndex((h) => aliases.includes(h));
    if (i >= 0) out[key] = i;
  }
  return out;
}

/** CSV with a header row (Mana Lab's own export, and common collection-app exports). */
export function parseCollectionCsv(text: string): ParseResult {
  const delimiter = (text.split(/\r?\n/, 1)[0] ?? '').includes(';') && !(text.split(/\r?\n/, 1)[0] ?? '').includes(',') ? ';' : ',';
  const table = parseCsv(text, delimiter);
  const errors: ParseResult['errors'] = [];
  const rows: CollectionRow[] = [];
  const [header, ...body] = table;
  if (!header) return { rows, errors: [{ line: 1, message: 'empty file' }], format: 'csv' };
  const idx = headerIndex(header);
  if (idx.name === undefined) {
    return { rows, errors: [{ line: 1, message: 'no "Name" column found in the header' }], format: 'csv' };
  }
  body.forEach((cells, i) => {
    const line = i + 2;
    const get = (k: keyof Omit<CollectionRow, 'line'>) => (idx[k] === undefined ? undefined : (cells[idx[k]!] ?? '').trim() || undefined);
    const name = get('name');
    if (!name) {
      errors.push({ line, message: 'missing card name' });
      return;
    }
    const qtyText = get('quantity') ?? '1';
    const quantity = Number.parseInt(qtyText, 10);
    if (!Number.isFinite(quantity) || quantity < 0) {
      errors.push({ line, message: `invalid quantity "${qtyText}"` });
      return;
    }
    const foilText = get('foil');
    rows.push({
      line,
      quantity,
      name,
      ...(get('setCode') ? { setCode: get('setCode')!.toUpperCase() } : {}),
      ...(get('collectorNumber') ? { collectorNumber: get('collectorNumber') } : {}),
      ...(get('condition') ? { condition: get('condition') } : {}),
      ...(get('location') ? { location: get('location') } : {}),
      ...(get('notes') ? { notes: get('notes') } : {}),
      ...(foilText ? { foil: /^(foil|yes|true|1|etched)$/i.test(foilText) } : {}),
    });
  });
  return { rows, errors, format: 'csv' };
}

// "4 Lightning Bolt", "4x Lightning Bolt", "4 Lightning Bolt|LEA|161", "4 Lightning Bolt (LEA) 161"
const TEXT_LINE = /^(\d+)\s*x?\s+(.+?)(?:\s*\|\s*([A-Za-z0-9]{2,6})(?:\s*\|\s*(\S+))?|\s+\(([A-Za-z0-9]{2,6})\)(?:\s+(\S+))?)?\s*$/;

/** Plain text: one card per line with an optional set/collector number. */
export function parseCollectionText(text: string): ParseResult {
  const rows: CollectionRow[] = [];
  const errors: ParseResult['errors'] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) return;
    const m = TEXT_LINE.exec(line);
    if (!m) {
      errors.push({ line: i + 1, message: `expected "<quantity> <card name>", got "${line}"` });
      return;
    }
    const setCode = m[3] ?? m[5];
    const collectorNumber = m[4] ?? m[6];
    rows.push({
      line: i + 1,
      quantity: Number.parseInt(m[1]!, 10),
      name: m[2]!.trim(),
      ...(setCode ? { setCode: setCode.toUpperCase() } : {}),
      ...(collectorNumber ? { collectorNumber } : {}),
    });
  });
  return { rows, errors, format: 'text' };
}

export function parseCollection(text: string, fileName?: string): ParseResult {
  const firstLine = (text.split(/\r?\n/).find((l) => l.trim()) ?? '').toLowerCase();
  const looksCsv = /\.csv$/i.test(fileName ?? '') || (/(^|[,;])\s*"?(name|card name)"?\s*([,;]|$)/.test(firstLine) && /[,;]/.test(firstLine));
  return looksCsv ? parseCollectionCsv(text) : parseCollectionText(text);
}

export interface ExportRow {
  quantity: number;
  name: string;
  setCode: string | null;
  setName: string | null;
  collectorNumber: string | null;
  rarity: string | null;
  condition: string | null;
  location: string | null;
  notes: string | null;
}

function cell(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Mana Lab's collection CSV; it re-imports losslessly with parseCollectionCsv. */
export function collectionCsv(rows: readonly ExportRow[]): string {
  const header = ['Quantity', 'Name', 'Set', 'Set Name', 'Collector Number', 'Rarity', 'Condition', 'Location', 'Notes'];
  const lines = rows.map((r) =>
    [r.quantity, r.name, r.setCode === '*' ? '' : r.setCode, r.setName, r.collectorNumber, r.rarity, r.condition, r.location, r.notes].map(cell).join(','),
  );
  return `${[header.join(','), ...lines].join('\r\n')}\r\n`;
}
