/**
 * Forward-only schema migrations (spec 9). Never edit a released migration; add a new one.
 */
export interface Migration {
  version: number;
  description: string;
  sql: string;
}

/**
 * Rebuilds the running per-card totals of experiments from card_game_stats (used by migration 7
 * and by ExperimentRepository.rebuildCardTotals). Counts only decisive games with card rows.
 */
export const CARD_TOTALS_REBUILD_SQL = `
DELETE FROM card_matchup_totals;
DELETE FROM seat_matchup_totals;
INSERT INTO seat_matchup_totals (matchup_id, seat, games, wins)
SELECT r.matchup_id, s.seat, COUNT(*), SUM(CASE WHEN r.winner_seat = s.seat THEN 1 ELSE 0 END)
  FROM simulation_results r JOIN (SELECT DISTINCT result_id, seat FROM card_game_stats) s ON s.result_id = r.id
 WHERE r.outcome = 'win' AND r.winner_seat IN (0, 1)
 GROUP BY r.matchup_id, s.seat;
INSERT INTO card_matchup_totals (matchup_id, seat, card_name, drawn_games, drawn_wins, open_games, cast_games, cast_wins,
  copies_drawn, copies_cast, spells, resolved, cast_turn_sum, extended, extended_drawn, dmg_players, dmg_creatures, unused)
SELECT r.matchup_id, c.seat, c.card_name,
       SUM(c.drawn > 0), SUM(c.drawn > 0 AND r.winner_seat = c.seat), SUM(c.opening_hand > 0),
       SUM(c.cast + c.lands_played > 0), SUM(c.cast + c.lands_played > 0 AND r.winner_seat = c.seat),
       SUM(c.drawn), SUM(c.cast + c.lands_played),
       SUM(CASE WHEN c.resolved IS NOT NULL THEN c.cast ELSE 0 END),
       SUM(COALESCE(c.resolved, 0)),
       SUM(CASE WHEN c.resolved IS NOT NULL THEN COALESCE(c.cast_turn_sum, 0) ELSE 0 END),
       SUM(c.resolved IS NOT NULL), SUM(c.resolved IS NOT NULL AND c.drawn > 0),
       SUM(CASE WHEN c.resolved IS NOT NULL THEN COALESCE(c.damage_to_players, 0) ELSE 0 END),
       SUM(CASE WHEN c.resolved IS NOT NULL THEN COALESCE(c.damage_to_creatures, 0) ELSE 0 END),
       SUM(CASE WHEN c.resolved IS NOT NULL THEN COALESCE(c.unused_at_end, 0) ELSE 0 END)
  FROM card_game_stats c JOIN simulation_results r ON r.id = c.result_id
 WHERE r.outcome = 'win' AND r.winner_seat IN (0, 1)
 GROUP BY r.matchup_id, c.seat, c.card_name;
`;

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
  {
    version: 2,
    description: 'Phase 2: Forge card catalog, full-text search, physical collection, card roles',
    sql: `
CREATE TABLE card_sets (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  release_date TEXT,
  type TEXT,
  scryfall_code TEXT
);

ALTER TABLE cards ADD COLUMN layout TEXT;
ALTER TABLE cards ADD COLUMN color_identity TEXT;
ALTER TABLE cards ADD COLUMN power TEXT;
ALTER TABLE cards ADD COLUMN toughness TEXT;
ALTER TABLE cards ADD COLUMN is_land INTEGER;
ALTER TABLE cards ADD COLUMN is_basic_land INTEGER;
ALTER TABLE cards ADD COLUMN is_creature INTEGER;
ALTER TABLE cards ADD COLUMN faces TEXT;
ALTER TABLE cards ADD COLUMN apis TEXT;
ALTER TABLE cards ADD COLUMN keywords TEXT;
ALTER TABLE cards ADD COLUMN mana_produces TEXT;
ALTER TABLE cards ADD COLUMN mana_tap INTEGER;
ALTER TABLE cards ADD COLUMN mana_ritual INTEGER;
ALTER TABLE cards ADD COLUMN mana_conditional INTEGER;
ALTER TABLE cards ADD COLUMN copy_limit TEXT;
ALTER TABLE cards ADD COLUMN in_catalog INTEGER NOT NULL DEFAULT 0;
CREATE INDEX cards_in_catalog ON cards(in_catalog, name);

ALTER TABLE card_printings ADD COLUMN artist TEXT;
ALTER TABLE card_printings ADD COLUMN in_catalog INTEGER NOT NULL DEFAULT 0;
CREATE INDEX card_printings_by_card ON card_printings(card_id);
CREATE INDEX card_printings_by_set ON card_printings(set_code);

-- Search over names, type lines and rules text (diacritics-insensitive: "lim-dul" finds Lim-Dûl).
CREATE VIRTUAL TABLE cards_fts USING fts5(
  name, type_line, oracle_text,
  content='cards', content_rowid='rowid',
  tokenize = "unicode61 remove_diacritics 2"
);

-- Physical inventory (spec 9.2). Several entries per printing are allowed (locations, conditions).
-- A printing whose set_code is '*' stands for "printing not recorded".
CREATE TABLE collection_entries (
  id TEXT PRIMARY KEY,
  printing_id TEXT NOT NULL REFERENCES card_printings(id),
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  condition TEXT,
  location TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX collection_by_printing ON collection_entries(printing_id);

-- Role tags (spec 10.4): rules-derived and curated, plus the user's overrides.
CREATE TABLE card_roles (
  card_id TEXT NOT NULL REFERENCES cards(id),
  role TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('rules', 'curated')),
  PRIMARY KEY (card_id, role, source)
);
CREATE TABLE card_role_overrides (
  card_id TEXT NOT NULL REFERENCES cards(id),
  role TEXT NOT NULL,
  present INTEGER NOT NULL CHECK (present IN (0, 1)),
  PRIMARY KEY (card_id, role)
);
`,
  },
  {
    version: 3,
    description: 'Phase 3: played games (spec 9.4) with seats and full event logs (spec 9.5)',
    sql: `
CREATE TABLE games (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('human_vs_ai', 'ai_vs_ai', 'hotseat')),
  engine_version TEXT NOT NULL,
  engine_commit TEXT NOT NULL,
  ruleset TEXT NOT NULL,
  -- Recorded for reference only: Forge randomness is not verified to be reproducible (spec 9.4).
  seed TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'cancelled', 'error', 'interrupted')),
  outcome TEXT CHECK (outcome IN ('win', 'draw', 'cancelled', 'error')),
  winner_seat INTEGER,
  outcome_reason TEXT,
  error TEXT,
  total_turns INTEGER,
  duration_ms INTEGER,
  perspective TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX games_by_start ON games(started_at);

CREATE TABLE game_players (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  seat INTEGER NOT NULL CHECK (seat IN (0, 1)),
  name TEXT NOT NULL,
  controller TEXT NOT NULL CHECK (controller IN ('human', 'ai')),
  ai_profile TEXT,
  deck_version_id TEXT NOT NULL REFERENCES deck_versions(id),
  forge_player_id TEXT,
  final_life INTEGER,
  mulligans INTEGER,
  PRIMARY KEY (game_id, seat)
);

-- The engine events as this app received them (already filtered for the recorded perspective).
CREATE TABLE game_events (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  turn INTEGER NOT NULL,
  type TEXT NOT NULL,
  event_json TEXT NOT NULL,
  PRIMARY KEY (game_id, sequence)
);
`,
  },
  {
    version: 4,
    description: 'Phase 4: full logs for recorded simulation games; board snapshots for played games',
    sql: `
-- Events and step snapshots of a recorded simulation game, gzip-compressed JSON.
CREATE TABLE simulation_logs (
  result_id TEXT PRIMARY KEY REFERENCES simulation_results(id) ON DELETE CASCADE,
  events_gz BLOB NOT NULL,
  snapshots_gz BLOB NOT NULL,
  event_count INTEGER NOT NULL,
  snapshot_count INTEGER NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0
);
-- Board snapshots of a played game (as seen by the recorded perspective), gzip-compressed JSON.
ALTER TABLE games ADD COLUMN snapshots_gz BLOB;
ALTER TABLE games ADD COLUMN snapshot_count INTEGER NOT NULL DEFAULT 0;
-- Why each player lost, as Forge reported it (LifeReachedZero, Milled, Conceded, ...).
ALTER TABLE game_players ADD COLUMN loss_reason TEXT;
`,
  },
  {
    version: 5,
    description: 'Phase 5: deck optimization runs; optimizer candidate decks and stage experiments',
    sql: `
-- 'optimizer' decks hold the candidate versions of one optimization run. They are hidden from the
-- deck list and from collection allocation, but their versions are ordinary immutable versions.
ALTER TABLE decks ADD COLUMN kind TEXT NOT NULL DEFAULT 'user' CHECK (kind IN ('user', 'optimizer'));
-- Experiments run by an optimization (baseline, stages, validation) belong to it.
ALTER TABLE experiments ADD COLUMN optimization_id TEXT;
CREATE INDEX experiments_by_optimization ON experiments(optimization_id);

CREATE TABLE optimizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  deck_id TEXT NOT NULL REFERENCES decks(id),
  baseline_version_id TEXT NOT NULL REFERENCES deck_versions(id),
  candidate_deck_id TEXT REFERENCES decks(id),
  config_json TEXT NOT NULL,
  -- Search bookkeeping (rounds, candidates, stage experiment ids). Results live in the experiments.
  state_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'cancelled', 'failed', 'interrupted')),
  error TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT
);
`,
  },
  {
    version: 6,
    description: 'Spec 12.2 per-card metrics; Forge AI-playability hints in the catalog',
    sql: `
-- NULL for games recorded before these metrics existed.
ALTER TABLE card_game_stats ADD COLUMN resolved INTEGER;
ALTER TABLE card_game_stats ADD COLUMN cast_turn_sum INTEGER;
ALTER TABLE card_game_stats ADD COLUMN damage_to_players INTEGER;
ALTER TABLE card_game_stats ADD COLUMN damage_to_creatures INTEGER;
ALTER TABLE card_game_stats ADD COLUMN unused_at_end INTEGER;
-- Forge's hint that its AI cannot play a card well (0); NULL until the catalog is rebuilt.
ALTER TABLE cards ADD COLUMN ai_playable INTEGER;
`,
  },
  {
    version: 7,
    description: 'Running per-card totals per matchup, so large experiment reports stay fast',
    sql: `
-- Updated in the same transaction as each stored game; equal to aggregating card_game_stats.
CREATE TABLE seat_matchup_totals (
  matchup_id TEXT NOT NULL REFERENCES experiment_matchups(id) ON DELETE CASCADE,
  seat INTEGER NOT NULL,
  games INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (matchup_id, seat)
);
CREATE TABLE card_matchup_totals (
  matchup_id TEXT NOT NULL REFERENCES experiment_matchups(id) ON DELETE CASCADE,
  seat INTEGER NOT NULL,
  card_name TEXT NOT NULL,
  drawn_games INTEGER NOT NULL DEFAULT 0, drawn_wins INTEGER NOT NULL DEFAULT 0, open_games INTEGER NOT NULL DEFAULT 0,
  cast_games INTEGER NOT NULL DEFAULT 0, cast_wins INTEGER NOT NULL DEFAULT 0, copies_drawn INTEGER NOT NULL DEFAULT 0,
  copies_cast INTEGER NOT NULL DEFAULT 0, spells INTEGER NOT NULL DEFAULT 0, resolved INTEGER NOT NULL DEFAULT 0,
  cast_turn_sum INTEGER NOT NULL DEFAULT 0, extended INTEGER NOT NULL DEFAULT 0, extended_drawn INTEGER NOT NULL DEFAULT 0,
  dmg_players INTEGER NOT NULL DEFAULT 0, dmg_creatures INTEGER NOT NULL DEFAULT 0, unused INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (matchup_id, seat, card_name)
);
${CARD_TOTALS_REBUILD_SQL}
`,
  },
];
