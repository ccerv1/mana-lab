import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDck } from '@mana-lab/domain';
import { applyTemplate, describeTemplateChanges, EXPERIMENT_TEMPLATES, mainCount, type VariantTemplate } from '../src/shared/templates.js';

const repo = path.resolve(import.meta.dirname, '../../..');
const bundled = (name: string) => parseDck(readFileSync(path.join(repo, 'resources', 'decks', `${name.toLowerCase().replace(/ /g, '-')}.dck`), 'utf8'));
const total = (l: ReturnType<typeof bundled>) => l.main.reduce((n, e) => n + e.quantity, 0);

describe('experiment templates (spec 16.1)', () => {
  it('lists the eight bundled templates', () => {
    expect(EXPERIMENT_TEMPLATES.map((t) => t.title)).toEqual([
      'Blue Tempo: 22 vs. 23 Islands',
      'Blue Tempo: Psychic Venom count',
      'Blue Tempo: Power Sink count',
      'Dark Dreams: Howling Mine',
      'Dark Dreams: Dark Ritual',
      'Dark Dreams: Hymn to Tourach',
      'Four-deck round robin',
      'Collection optimization',
    ]);
  });

  it('keeps the deck size and applies exactly the stated changes to the bundled decks', () => {
    for (const t of EXPERIMENT_TEMPLATES.filter((x): x is VariantTemplate => x.kind === 'variant')) {
      const base = bundled(t.deck);
      const { list, changes } = applyTemplate(base, t, t.fillDefault);
      expect(total(list), t.id).toBe(total(base));
      for (const c of changes) expect(mainCount(list, c.card) - mainCount(base, c.card), `${t.id} ${c.card}`).toBe(c.delta);
      expect(list.sideboard).toEqual(base.sideboard);
    }
    const islands = applyTemplate(bundled('Blue Tempo'), EXPERIMENT_TEMPLATES[0] as VariantTemplate, 'Phantasmal Terrain');
    expect(describeTemplateChanges(islands.changes)).toBe('+1 Island, −1 Phantasmal Terrain');
    expect(mainCount(islands.list, 'Island')).toBe(23);
    const sink = applyTemplate(bundled('Blue Tempo'), EXPERIMENT_TEMPLATES[2] as VariantTemplate, 'Counterspell');
    expect(describeTemplateChanges(sink.changes)).toBe('−3 Power Sink, +3 Counterspell');
  });

  it('refuses a balancing card with too few copies', () => {
    expect(() => applyTemplate(bundled('Blue Tempo'), EXPERIMENT_TEMPLATES[0] as VariantTemplate, 'Ancestral Recall')).toThrow(/too few copies of Ancestral Recall/);
  });
});
