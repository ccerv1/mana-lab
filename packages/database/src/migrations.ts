/**
 * Forward-only schema migrations (spec 9). Never edit a released migration; add a new one.
 */
export interface Migration {
  version: number;
  description: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    description: 'Phase 1: cards, decks with immutable versions, experiments and simulation results',
    sql: `
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Canonical card definitions. Phase 1 fills them from Forge (cards.resolve); Scryfall later.
CREATE TABLE cards (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  oracle_id TEXT,
  mana_cost TEXT,
  mana_value REAL,
  colors TEXT,
  type_line TEXT,
  oracle_text TEXT,
  forge_name TEXT,
  forge_supported INTEGER,
  metadata_source TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE card_printings (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id),
  scryfall_id TEXT,
  set_code TEXT NOT NULL,
  set_name TEXT,
  collector_number TEXT NOT NULL DEFAULT '',
  rarity TEXT,
  image_uri TEXT,
  local_image_path TEXT,
  release_date TEXT,
  UNIQUE (card_id, set_code, collector_number)
);

CREATE TABLE decks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  archetype TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  source TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Immutable snapshots. dck_text is the exact Forge deck file used by games and simulations.
CREATE TABLE deck_versions (
  id TEXT PRIMARY KEY,
  deck_id TEXT NOT NULL REFERENCES decks(id),
  parent_version_id TEXT REFERENCES deck_versions(id),
  version_number INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  dck_text TEXT NOT NULL,
  main_count INTEGER NOT NULL,
  sideboard_count INTEGER NOT NULL,
  notes TEXT,
  validation_json TEXT,
  validated_engine_commit TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (deck_id, version_number)
);
CREATE INDEX deck_versions_by_deck ON deck_versions(deck_id, version_number);

CREATE TABLE deck_cards (
  id TEXT PRIMARY KEY,
  deck_version_id TEXT NOT NULL REFERENCES deck_versions(id),
  card_id TEXT NOT NULL REFERENCES cards(id),
  printing_id TEXT REFERENCES card_printings(id),
  zone TEXT NOT NULL CHECK (zone IN ('main', 'sideboard')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  position INTEGER NOT NULL
);
CREATE INDEX deck_cards_by_version ON deck_cards(deck_version_id);

-- Versions are immutable once written.
CREATE TRIGGER deck_versions_immutable BEFORE UPDATE OF deck_id, version_number, content_hash, dck_text, main_count, sideboard_count, parent_version_id ON deck_versions
BEGIN
  SELECT RAISE(ABORT, 'deck versions are immutable');
END;
CREATE TRIGGER deck_cards_immutable BEFORE UPDATE ON deck_cards
BEGIN
  SELECT RAISE(ABORT, 'deck versions are immutable');
END;

CREATE TABLE experiments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('head_to_head', 'round_robin', 'variant_comparison')),
  config_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'cancelled', 'failed', 'interrupted')),
  engine_version TEXT,
  engine_commit TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT
);

CREATE TABLE experiment_matchups (
  id TEXT PRIMARY KEY,
  experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  deck_version_a_id TEXT NOT NULL REFERENCES deck_versions(id),
  deck_version_b_id TEXT NOT NULL REFERENCES deck_versions(id),
  games_requested INTEGER NOT NULL CHECK (games_requested > 0),
  UNIQUE (experiment_id, position)
);

-- One engine batch: a contiguous range of game indices sent to one worker.
CREATE TABLE simulation_runs (
  id TEXT PRIMARY KEY,
  experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  matchup_id TEXT NOT NULL REFERENCES experiment_matchups(id) ON DELETE CASCADE,
  worker_index INTEGER NOT NULL,
  game_index_start INTEGER NOT NULL,
  game_count INTEGER NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
  engine_commit TEXT,
  error TEXT,
  started_at TEXT NOT NULL,
  completed_at TEXT
);

-- One row per game. Seat 0 always plays deck A, seat 1 deck B.
CREATE TABLE simulation_results (
  id TEXT PRIMARY KEY,
  experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  matchup_id TEXT NOT NULL REFERENCES experiment_matchups(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES simulation_runs(id) ON DELETE SET NULL,
  game_index INTEGER NOT NULL,
  seed TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('win', 'draw', 'turn_limit', 'timeout', 'error')),
  winner_seat INTEGER,
  starting_seat INTEGER NOT NULL,
  turns INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  win_condition TEXT,
  error TEXT,
  a_final_life INTEGER,
  b_final_life INTEGER,
  a_mulligans INTEGER,
  b_mulligans INTEGER,
  engine_commit TEXT NOT NULL,
  raw_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (matchup_id, game_index)
);
CREATE INDEX simulation_results_by_experiment ON simulation_results(experiment_id);

-- Per-card observations per game and seat (spec 12.2), queryable with SQL.
CREATE TABLE card_game_stats (
  result_id TEXT NOT NULL REFERENCES simulation_results(id) ON DELETE CASCADE,
  seat INTEGER NOT NULL,
  card_name TEXT NOT NULL,
  drawn INTEGER NOT NULL,
  opening_hand INTEGER NOT NULL,
  cast INTEGER NOT NULL,
  lands_played INTEGER NOT NULL,
  PRIMARY KEY (result_id, seat, card_name)
);
`,
  },
];
