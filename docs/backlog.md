# Implementation backlog

Ordered by the roadmap (spec 22). Phase 0 is complete; see `docs/forge-integration.md`.

## Needs input from the owner

- [x] Real deck files for Blue Tempo and Dark Dreams (supplied 2026-11-27, in `resources/decks/`).
- [ ] Check the quantities of Ray of Command, Dark Ritual and the dual lands against the physical
      decks, and the specific printings owned (files default to each card's earliest set).
- [ ] Confirm target OS for the first installer (spec 19.1). Linux builds are verified here;
      macOS and Windows builds must be produced on those systems (or in CI).

## Phase 1 — simulation desktop application (done)

- [x] Electron shell (electron-vite, React, Tailwind) with hardened `BrowserWindow`, typed preload
      API, Zod-validated IPC.
- [x] `packages/database` on `node:sqlite` (ADR 0005): migrations, WAL, foreign keys, immutable
      deck versions with content hashes, experiments, runs, per-game results, per-card stats.
- [x] Card metadata from Forge (`cards.resolve`: cost, mana value, colors, type, text).
- [x] Deck import (.dck, plain text, paste, bundled examples), versioning, duplication, export,
      Forge validation.
- [x] Engine pool (utility engine + workers), crash handling, no orphaned JVMs on quit.
- [x] Simulation scheduler: batches, parallel workers, per-game persistence, cancel, resume,
      worker replacement with retry.
- [x] Head-to-head experiments with win rate (Wilson CI), play/draw split, game-length chart,
      outcome breakdown, card performance, game log, history, CSV/JSON export.
- [x] Packaging config (electron-builder) and engine staging (`pnpm engine:stage`).
- [ ] Round-robin and variant-comparison modes in the UI (the scheduler and schema already handle
      several matchups per experiment).
- [ ] Bundle a Java runtime (Phase 6) — today the app needs Java 17+ installed.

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
