# Implementation backlog

Ordered by the roadmap (spec 22). Phase 0 is complete; see `docs/forge-integration.md`.

## Needs input from the owner

- [ ] **Real deck files.** Replace the placeholder Blue Tempo and Dark Dreams lists in
      `resources/decks/` with the actual `.dck` files and reconcile them with the physical
      collection before treating any result as meaningful.
- [ ] Confirm target OS for the first desktop build (spec 19.1: developer's own OS first).

## Phase 1 — simulation desktop application

- [ ] `apps/desktop`: Electron + electron-vite + React + Tailwind shell with `contextIsolation`,
      `sandbox`, no `nodeIntegration`; narrow typed preload API (spec 17.2).
- [ ] `packages/database`: better-sqlite3, migrations, WAL, foreign keys; tables from spec 9.1
      (decks, deck_versions with `deckContentKey` hash, games with `engine_commit`, experiments,
      simulation_runs, simulation_results incl. per-card telemetry).
- [ ] Engine process manager in main: spawn/health/restart, kill on quit, orphan prevention, JVM
      heap and worker settings, bundled-JRE detection.
- [ ] Simulation scheduler: expand experiments into `{decks, games, gameIndexOffset}` batches
      (25–100 games), distribute over workers, persist each `simulation.gameCompleted`
      transactionally, resume incomplete experiments, replace workers with `workerHealthy: false`.
- [ ] Laboratory screens: head-to-head config, live progress, cancel, results (win rate + Wilson
      CI, play/draw split, game-length histogram via Plotly, excluded-game counts), CSV/JSON export.
- [ ] Deck import (.dck and plain text via `@mana-lab/domain`), immutable versions, Forge validation.

## Phase 2 — collection and deck builder

- [ ] `packages/card-data`: Scryfall bulk data import, Forge-name ↔ Oracle-id mapping with an
      unresolved-card report (split cards, alternate names, tokens), printings, image cache.
- [ ] Collection CRUD, CSV/text import/export, multi-location entries, allocation conflicts.
- [ ] Deck builder: search, printings, analysis (curve, colors, mana sources vs lands — Maze of Ith
      and Bazaar of Baghdad are lands without mana abilities), roles, version history, branching.

## Phase 3 — interactive gameplay

- [ ] Battlefield UI on `GameState` + `DecisionRequest`; unsupported decision kinds fail visibly.
- [ ] Card regression scenarios (spec 20.2) driven through the bridge: Psychic Venom + Twiddle,
      Howling Mine + Icy Manipulator, Underworld Dreams + Wheel of Fortune, Counterspell + Fork,
      Mirror Universe, Control Magic, Unstable Mutation, Ray of Command, Recall, Copy Artifact,
      Pirate Ship + Phantasmal Terrain, Flood, Maze of Ith, Bazaar of Baghdad. Needs a bridge
      method to set up a board state (Forge's `GameState` puzzle format is a candidate).
- [ ] Exercise `choose_cards`, `order_items` and `input_text` with scenarios.
- [ ] Manual combat damage division using Forge-side validation.
- [ ] Priority-stop configuration UI (`game.setPriorityStops`), keyboard shortcuts.
- [ ] Evaluate Forge's `UndoManager` for live undo (currently disabled).

## Phase 4 — spectator mode and telemetry

- [ ] Spectator controls on `game.setPlayback` (pause/step/delay exist in the bridge).
- [ ] Event log persistence and replay viewer (events + optional snapshots).
- [ ] Card attribution beyond draw/cast (damage, life gained, counters), recorded as unknown when
      not attributable.
- [ ] Verify seed reproducibility on target machines; flip `seededRandomness` if it holds.

## Phase 5 — optimization

- [ ] `packages/optimizer`: constrained one-card substitutions, successive halving, independent
      validation, collection constraints, locked cards.

## Phase 6 — distribution

- [ ] jlink runtime, electron-builder per platform, resources outside ASAR, license notices
      (GPL-3.0 corresponding source, OpenJDK, Scryfall terms, artwork not redistributed).

## Known engine-side gaps

- No explicit "spell countered" event; currently visible as stack→graveyard zone changes.
- `cards.search` not implemented in the engine (by design; use local metadata).
- Hot-seat perspective follows the deciding player; the renderer must hide the screen between turns.
