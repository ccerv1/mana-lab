export * from './db.js';
export * from './migrations.js';
export * from './cards.js';
export * from './decks.js';
export * from './experiments.js';

import { CardRepository } from './cards.js';
import { Database } from './db.js';
import { DeckRepository } from './decks.js';
import { ExperimentRepository, SettingsRepository } from './experiments.js';

/** All repositories over one connection. */
export interface Store {
  db: Database;
  cards: CardRepository;
  decks: DeckRepository;
  experiments: ExperimentRepository;
  settings: SettingsRepository;
}

export function openStore(file: string): Store {
  const db = Database.open(file);
  return {
    db,
    cards: new CardRepository(db),
    decks: new DeckRepository(db),
    experiments: new ExperimentRepository(db),
    settings: new SettingsRepository(db),
  };
}
