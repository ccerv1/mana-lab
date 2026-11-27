import path from 'node:path';
import { DeckParseError, parseDck, parsePlainList, type DeckList, type DeckValidation } from '@mana-lab/domain';
import type { Store } from '@mana-lab/database';
import type { EngineClient } from '@mana-lab/engine-client';
import type { DeckVersionDetail, ImportResult, SaveVersionResult } from '../shared/api.js';

/** Recognizes a Forge .dck file or a plain "4 Card Name" list. Format handling only, no rules. */
export function parseDeckText(text: string, fallbackName: string): DeckList {
  if (/^\s*\[(metadata|main)\]/im.test(text)) {
    const hasName = /^\s*name\s*=/im.test(text);
    return parseDck(hasName ? text : `[metadata]\nName=${fallbackName}\n${text}`);
  }
  return parsePlainList(text, fallbackName);
}

export function nameFromFile(fileName: string | undefined): string {
  if (!fileName) return 'Imported deck';
  return path.basename(fileName).replace(/\.(dck|txt|dec)$/i, '').replace(/[-_]+/g, ' ').trim() || 'Imported deck';
}

/**
 * Deck import, versioning, validation and export. Legality is always Forge's verdict
 * (decks.validate on the utility engine); without an engine a deck is stored as "not validated".
 */
export class DeckService {
  constructor(
    private readonly store: Store,
    private readonly engine: () => Promise<EngineClient>,
    private readonly onChange: () => void = () => {},
  ) {}

  async importTexts(items: Array<{ text: string; fileName?: string; name?: string; archetype?: string; tags?: string[] }>): Promise<ImportResult> {
    const result: ImportResult = { imported: [], errors: [], cancelled: false };
    for (const item of items) {
      const source = item.fileName ?? item.name ?? 'pasted list';
      try {
        const list = parseDeckText(item.text, item.name ?? nameFromFile(item.fileName));
        if (item.name) list.name = item.name;
        if (list.main.length === 0) throw new Error('no main-deck cards found');
        const { deck, version } = this.store.decks.create(list, {
          ...(item.fileName ? { source: path.basename(item.fileName) } : {}),
          ...(item.archetype ? { archetype: item.archetype } : {}),
          ...(item.tags ? { tags: item.tags } : {}),
        });
        result.imported.push({ deck, version, validation: null });
      } catch (e) {
        result.errors.push({ source, message: e instanceof DeckParseError ? e.message : (e as Error).message });
      }
    }
    this.onChange();
    // Ask Forge about each new version and enrich card metadata (best effort; works offline).
    for (const entry of result.imported) {
      entry.validation = await this.validate(entry.version.id).catch(() => null);
      entry.version = this.store.decks.getVersion(entry.version.id) ?? entry.version;
    }
    await this.enrichMetadata().catch(() => 0);
    if (result.imported.length > 0) this.onChange();
    return result;
  }

  async saveVersion(deckId: string, text: string, notes?: string): Promise<SaveVersionResult> {
    const deck = this.store.decks.getDeck(deckId);
    if (!deck) throw new Error('Deck not found');
    const list = parseDeckText(text, deck.name);
    list.name = deck.name;
    if (list.main.length === 0) throw new Error('No main-deck cards found');
    const { version, created } = this.store.decks.addVersion(deckId, list, notes ?? null);
    this.onChange();
    const validation = created || !version.validation ? await this.validate(version.id).catch(() => null) : version.validation;
    if (created) await this.enrichMetadata().catch(() => 0);
    this.onChange();
    return { version: this.store.decks.getVersion(version.id)!, created, validation };
  }

  async validate(versionId: string): Promise<DeckValidation> {
    const version = this.store.decks.getVersion(versionId);
    if (!version) throw new Error('Deck version not found');
    const client = await this.engine();
    const validation = await client.validateDeck(version.dckText);
    this.store.decks.setValidation(versionId, validation, client.capabilities?.forgeCommit ?? 'unknown');
    return validation;
  }

  /** Fills descriptive card metadata (cost, type, text) from Forge for cards that lack it. */
  async enrichMetadata(): Promise<number> {
    const names = this.store.decks.cardNamesNeedingMetadata();
    if (names.length === 0) return 0;
    const client = await this.engine();
    let updated = 0;
    for (let i = 0; i < names.length; i += 200) {
      const resolutions = await client.resolveCards(names.slice(i, i + 200));
      updated += this.store.cards.applyForgeResolutions(resolutions);
    }
    return updated;
  }

  duplicate(versionId: string, name: string): DeckVersionDetail {
    const { deck, version } = this.store.decks.duplicate(versionId, name);
    const source = this.store.decks.getVersion(versionId);
    if (source?.validation && source.validatedEngineCommit) {
      // identical content, same engine: the verdict carries over
      this.store.decks.setValidation(version.id, { ...source.validation, name }, source.validatedEngineCommit);
    }
    this.onChange();
    return { deck, version: this.store.decks.getVersion(version.id)!, cards: this.store.decks.versionCards(version.id) };
  }

  versionDetail(versionId: string): DeckVersionDetail {
    const version = this.store.decks.getVersion(versionId);
    if (!version) throw new Error('Deck version not found');
    return { version, deck: this.store.decks.getDeck(version.deckId)!, cards: this.store.decks.versionCards(versionId) };
  }
}
