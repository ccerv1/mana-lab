# Implementation backlog

Ordered by the roadmap (spec 22). Phase 0 is complete; see `docs/forge-integration.md`.

## Needs input from the owner

- [x] Real deck files for Blue Tempo and Dark Dreams (supplied 2026-11-27, in `resources/decks/`).
- [ ] Check the quantities of Ray of Command, Dark Ritual and the dual lands against the physical
      decks, and the specific printings owned (files default to each card's earliest set).
- [x] Target OS for the first installer: **macOS** (2026-11-27). CI is configured to build dmg/zip
      for arm64 and x64 on a macOS runner and to run the packaged-app experiment test there. Builds are unsigned
      until Phase 6: open the app the first time with right-click → Open (or
      `xattr -dr com.apple.quarantine "Mana Lab.app"`).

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
- [x] Round-robin and variant-comparison modes in the UI (Phase 4).
- [x] Bundle a Java runtime (Phase 6: jlink runtime in every build).

## Phase 2 — collection and deck builder (done)

- [x] Card catalog from Forge (`cards.catalog`, `cards.sets`; ADR 0006): 33,943 cards, 98,528
      printings, 687 sets imported into SQLite with FTS5 search in ~15 s, rebuilt when the Forge
      commit changes. Scryfall only for images (on-demand, rate-limited, cached with a budget).
- [x] `packages/card-data`: role classification (rules + curated + user overrides), collection
      CSV/text parsing and CSV export, Scryfall image URLs.
- [x] Collection: entries per printing/condition/location, paste and file import with per-line
      errors, export, allocation conflicts across active decks, per-deck and draft availability.
- [x] Deck editor: search with color/type/set/ownership filters, quantities, printings, main ↔
      sideboard, live analysis, house rules, availability, save as immutable version with Forge
      validation, branch to a new deck, simulate immediately.
- [x] Analysis (`@mana-lab/analytics`): curve, pips vs land/nonland sources (lands without mana
      abilities, rocks, creatures, rituals and conditional sources reported separately), early
      plays, opening-hand probabilities, roles; version comparison.
- [x] House rules in Settings (deck size, copies, sideboard, banned, restricted, allowed sets with
      an Old School preset).
- [x] Rebuild the catalog automatically when the Forge commit or the bridge's export format
      changes (catalog format version), or manually from Settings.
- [x] (Optional, beyond the spec) collection by location views, bulk edit, undo for deletions.
- [ ] Prices, Oracle IDs and rulings as optional Scryfall enrichment (not needed so far).

## Phase 3 — interactive gameplay (done)

- [x] Battlefield on `GameState` + `DecisionRequest` (ADR 0007): life, hand, library, graveyard,
      exile, lands, creatures, other permanents, attachments, tapped state, counters, damage,
      summoning sickness, combat, phase/step, active player and priority, stack, inspector, log.
- [x] Every decision kind that comes up in games with the owner's decks is answerable: mulligan,
      play/draw, priority, costs (auto or manual), targets (cards, players, stack), attackers,
      blockers, card choices, ordering, X, yes/no, text, damage division. Unknown dialog kinds fail
      visibly.
- [x] Keyboard shortcuts (spec 7.4), priority-stop configuration, concede, abandon.
- [x] Modes: human vs AI, hot-seat with a hand-off screen, AI vs AI with pause/step/speed.
- [x] `GameService` with a dedicated engine per game; games recorded with deck versions, Forge
      commit, outcome and full event log; history with readable logs.
- [x] Full-game tests: a seeded robot completes games with Blue Tempo and Dark Dreams on the human
      side (and Blue Tempo vs Green Aggro for blocks); Playwright plays a complete game through the
      UI. Hidden information checked in states, events, reveals, API snapshots and the DOM.
- [x] Card regression scenarios (spec 20.2) through the bridge with `game.setupState` (Forge's own
      game-state format): Psychic Venom + Twiddle, Psychic Venom + Power Sink, Howling Mine + Icy
      Manipulator (and without), Underworld Dreams + Wheel of Fortune, Fork copying Lightning Bolt,
      Counterspell, Mirror Universe, Control Magic, Unstable Mutation, Ray of Command, Recall, Copy
      Artifact, Pirate Ship with and without Phantasmal Terrain, Flood's targets, Maze of Ith,
      Bazaar of Baghdad (`packages/engine-client/test/scenarios.integration.test.ts`).
- [x] Fork copying the opponent's Counterspell: the copy counters it and the original spell
      resolves (with a lethal Fireball, which Forge's AI counters; it lets a lethal Bolt resolve).
- [x] Manual combat damage division (several blockers, trample) with Forge's lethal amounts; the
      bridge enforces the order Forge's own dialog enforces (scenario test).
- [x] Surface "cards Forge's AI plays poorly" (Forge's AI:RemoveDeck hints) on the deck page and in
      experiment card tables.
- [x] The battlefield inspector shows each card's printing from the deck (set code from Forge).
- [x] (Optional) drag a highlighted hand card onto the battlefield (sends the same option as a click).
- [ ] (Optional) choose a different printing's artwork than the deck's on the battlefield.
- [ ] Live undo: deferred by spec 15.2 until engine-supported checkpointing is proven (Forge's
      `UndoManager` stays disabled). Replays cover historical state.

## Phase 4 — spectator mode and telemetry

- [x] AI-versus-AI live viewing with pause, step, speed and fast-forward (Play → Watch AI vs AI).
- [x] Full logs for selected simulation games (`recordGameIndices`; every tenth game by default):
      events plus a board snapshot at each step, gzip-compressed (~0.1 MB per game).
- [x] Played games record board snapshots for replay (the player's view).
- [x] Replay viewer for played and simulated games: step, play, scrub, jump to turn, log, stack,
      inspector; report of why the game ended (life over time, biggest swings with sources,
      damage by source, per-player counts), readable log export.
- [x] Per-card statistics reconcile with the recorded events (integration test).
- [x] Round-robin and variant-comparison experiments with a matchup matrix (diverging scale,
      Wilson intervals, standings).
- [x] Reproducibility check: re-run an experiment with the same seeds and compare game by game
      (integration test: 12/12 identical on the reference machine).
- [x] Card attribution beyond draw/cast: resolution rate, average cast turn, damage to the opponent
      and their creatures, unused copies (conservative; life gained, extra draws, discards, removal
      and counters are not attributable from Forge's events and are not reported).

## Phase 5 — optimization

- [x] `packages/optimizer`: constrained one-card substitutions (spell/land swaps, land count range,
      colors with mana-source check, role matching, preferred sets, locked and excluded cards),
      collection constraints (owned / not used by other decks / any card; basics unlimited),
      observation-ordered and interleaved hypotheses, successive halving with a same-seed control,
      multi-opponent objectives (weighted / worst case / minimum), budget presets.
- [x] Every candidate passes house rules and Forge's deck validation before it plays; rejections
      are shown with Forge's reason.
- [x] Phases run as hidden experiments (resumable, inspectable); candidates are immutable versions
      of a hidden deck (ADR 0008).
- [x] Independent validation on fresh seeds, with held-out opponents; verdict from Newcombe /
      Agresti–Caffo intervals; data-only rationale.
- [x] Save a recommendation as a new deck version (note records changes and validation).
- [x] Bundled experiment templates (spec 16.1), each variant validated by Forge.
- [x] (Optional, beyond spec 13.3's local search) multi-copy changes: *Copies per change* lets a
      round swap up to four copies of one card for as many of another (same constraints, same
      Forge validation).
- [x] (Optional) sideboard-aware searches: sideboard cards can swap into the main deck (the cut
      copies go to the sideboard), and the deck's own sideboard copies count against the
      collection.
- [ ] (Optional) changes to several different cards in one round.
- [x] Time estimates from this computer's measured games per minute (median of recent experiments).

## Phase 6 — distribution and polish

- [x] jlink runtime in every build (`pnpm engine:stage`), preferred over any installed Java;
      verified by `engine:stage --verify` and the packaged-app test with JAVA_HOME unset.
- [x] Release workflow: per-OS installers (macOS arm64 and x64, Windows, Linux), packaged-app
      test, checksums, draft GitHub release; signing and notarization when secrets exist.
- [x] Database backup (VACUUM INTO) and checked restore that keeps the previous database.
- [x] Crash recovery: unclean-shutdown notice with resume links, local crash log, renderer
      reload; e2e kills the app mid-experiment.
- [x] Performance: experiment reports from running per-card totals (10,000 games: ~940 ms → ~70 ms),
      equivalence-tested against the full computation; startup and search measured
      (`docs/distribution.md`).
- [x] Accessibility audit (axe-core, WCAG 2 A/AA) on every screen in both themes; fixed contrast
      of muted text, filled buttons and light-theme status inks, tapped-card dimming, keyboard
      access to the game log, ARIA on hidden cards, matchup-matrix cell text.
- [ ] Signing certificates and notarization credentials (owner).
- [x] Prefetch card images of active decks and the collection for offline use.
- [x] Licenses and notices (Settings → About): Mana Lab and Forge GPL, the OpenJDK runtime's
      module notices, every Java library in the bridge jar (from its Maven metadata) and every npm
      package in the bundles (recorded at build time), Scryfall/WotC notes; full text export.

## Spec 14.4 / 20.3 additions

- [x] AI quality benchmarks: nine tactical positions where Forge's AI acts; results recorded, not
      asserted (`docs/ai-benchmarks.md`: 6 of 9 found on Forge 2.0.16).
- [x] Forge's AI:RemoveDeck:All hints in the catalog; AI-limited cards listed on the deck page and
      marked in experiment card tables.
- [x] Failure tests: engine that cannot start (fails fast, clear message), database write failure
      during a run (stops as failed, keeps saved games, resumes).

## Known engine-side gaps

- No explicit "spell countered" event; currently visible as stack→graveyard zone changes.
- `cards.search` not implemented in the engine (by design; the app searches its local catalog).
- Hot-seat perspective follows the deciding player; the renderer must hide the screen between turns.
