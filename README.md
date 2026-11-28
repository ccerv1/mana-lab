# Mana Lab

A local-first desktop laboratory for playing, simulating, analysing and optimizing Magic: The
Gathering decks — with the [Forge](https://github.com/Card-Forge/forge) rules engine as the sole
authority on the rules.

**Status: all roadmap phases (0–6) and the spec's requirements implemented; signed releases wait
for the owner's certificates.** Per-card metrics with conservative attribution, Forge AI benchmarks
([`docs/ai-benchmarks.md`](docs/ai-benchmarks.md)), manual combat damage assignment and a licenses
screen complete the spec. Installers carry their own Java runtime; the database can be backed up and
restored; an interrupted session is reported with what can be resumed; every screen passes an
automated WCAG AA audit; card images can be downloaded ahead for offline use
([`docs/distribution.md`](docs/distribution.md)). Search for better versions of a deck within your
collection: card substitutions under your constraints, screened by successive halving and
checked again on fresh games before anything is recommended; save the result as a new deck
version. Replay any played or recorded game and see why it ended the way it did; run round robins,
variant comparisons and the bundled experiment templates. Play your decks against Forge's AI,
hot-seat against a friend, or watch the AI play itself, on a battlefield that shows exactly what
Forge offers. The Electron app also keeps your physical
collection, builds and edits decks against it with live analysis and house rules, flags cards your
decks compete for, versions every change, validates decks with Forge, runs experiments
on parallel Forge workers, and reports win rates with confidence intervals, game lengths, excluded
games and per-card statistics. Phase 0 evidence: [`docs/forge-integration.md`](docs/forge-integration.md).
Using the app: [`docs/play.md`](docs/play.md) (playing games and replays),
[`docs/collection.md`](docs/collection.md) (collection and deck builder),
[`docs/laboratory.md`](docs/laboratory.md) (experiments) and
[`docs/optimization.md`](docs/optimization.md) (deck optimization). First target platform: macOS.

## What works today

- **Desktop app** (Electron, React): Home, Collection, Decks (with editor and comparison), Play
  (with replays), Laboratory, Optimize and Settings screens.
- **Optimize**: pick a deck, the opponents it should beat (with importance) and held-out
  opponents; lock cards, exclude cards, bound the land count and colors, and limit new cards to
  your collection. Mana Lab tries one-copy substitutions (lands included; optionally swaps of up to four copies), gives the promising ones
  more games in successive stages, validates each candidate deck with Forge, and checks the best
  deck against the baseline on fresh seeds. The recommendation lists the changes, per-opponent win
  rates with confidence intervals, an honest verdict and the data behind each change.
- **Play**: human vs Forge AI, hot-seat with hidden hands, or AI vs AI with playback controls. The
  battlefield shows life, zones, permanents, attachments, combat, the stack and a game log built
  from engine events; every legal action Forge offers is highlighted and listed; keyboard
  shortcuts, priority stops, concede and abandon. Games are recorded with exact deck versions,
  the Forge commit and the full event log; the opponent's hidden cards never reach the app.
- **Card catalog** built from Forge itself (every card Forge can play, every printing and set),
  searchable offline by name, rules text, color, type, set and ownership. Card images come from
  Scryfall on first view and are cached; nothing else touches the network.
- **Collection**: paste or import lists and CSV files (unknown cards and printings are reported,
  never guessed), per-printing entries with condition and location, CSV export, and allocation
  conflicts when your active decks together need more copies than you own.
- **Deck editor**: add cards from search, choose printings, move cards to the sideboard, see the mana
  curve, colored symbols against land and nonland sources (Maze of Ith counted as a land without
  mana, rituals separately), opening-hand odds and roles while you edit; house rules (deck size,
  copies, banned/restricted, allowed sets with an Old School preset); save an immutable version and
  simulate it right away; branch variants; compare any two versions.
- **Decks**: import Forge `.dck` files or plain lists (file picker, paste, or the bundled examples),
  immutable versions with history and notes ("23 Islands, cut Twiddle"), Forge validation, card
  types and costs from Forge, duplicate/branch, `.dck` export.
- **Experiments**: pick two exact deck versions, number of games, starting-player policy, seed,
  turn and time limits, AI profiles and worker count. Games are spread over parallel Forge
  processes, persisted one by one in SQLite, and can be cancelled and resumed. Results: win rate
  with 95% Wilson interval, on the play/on the draw, game-length distribution by winner, outcome
  breakdown (draws, turn limits, timeouts and engine errors shown separately and never counted as
  losses), mulligan rates, per-card draw/cast/win-when-drawn tables, a paged game log, and CSV/JSON
  export that includes the exact deck lists and Forge commit.

Engine (Phase 0):

- Forge `forge-2.0.16` built from a pinned submodule, unmodified.
- **Batch simulation** of AI-vs-AI games through a long-lived Java bridge: balanced starting seats,
  seeds, turn limits and timeouts reported distinctly, per-card telemetry. ~42 games/min on one
  worker, ~63 games/min on four (4 vCPUs).
- **Interactive play** through Forge's own human controller: Human vs AI, hot-seat Human vs Human
  and spectated AI vs AI, driven entirely by JSON decisions (priority, mulligan, targets, mana
  payment, X costs, attackers, blockers, …) with hidden information filtered by Forge's visibility
  rules.
- A TypeScript client that validates every message with shared Zod schemas, plus Wilson confidence
  intervals, exact opening-hand probabilities and matchup/card reports.
- The upstream `forge sim` command wrapped and parsed as an independent cross-check.

## Install the app

Download the installer for your computer from the repository's **Releases** page. Each installer
carries its own Java runtime and Forge engine, so nothing else needs installing:

| Computer | File |
|---|---|
| Mac with Apple silicon (M1 or later) | the `.dmg` ending in `mac-arm64` |
| Mac with an Intel processor | the `.dmg` ending in `mac-x64` |
| Windows | the `.exe` installer |
| Linux | the `.AppImage` |

Until the builds are signed, macOS blocks the first launch: open **System Settings → Privacy &
Security** and click **Open Anyway** (macOS 14 and earlier: right-click the app → **Open**). On
Windows choose **More info → Run anyway**. Releases are made by pushing a `v*` tag (see
[`docs/distribution.md`](docs/distribution.md)); every CI run also uploads installers as artifacts.

The rest of this README is for building from source.

## Requirements

- Node.js ≥ 22.12 and pnpm 10
- JDK 17+ (tested with OpenJDK 21) and Maven 3.9
- ~3 GB free disk for the Forge checkout and build

## Getting started

```bash
pnpm install
```

```bash
pnpm bootstrap        # fetch the pinned Forge submodule and build Forge + the bridge (~5 min first time)
```

```bash
pnpm test             # TypeScript unit and contract tests (no Java needed)
```

```bash
pnpm test:engine      # JUnit tests for the bridge (uses the real card database)
```

```bash
pnpm test:integration # real-engine tests: simulation, a genuine human decision, hidden info, cancellation
```

```bash
pnpm spike            # benchmark + evidence run; writes docs/spike/phase0-results.json
```

```bash
pnpm dev              # run the desktop app with hot reload
```

```bash
pnpm test:e2e         # build the app and drive it with Playwright (needs a display; use xvfb-run on Linux servers)
```

```bash
pnpm package          # stage engine files and build installers for the current OS into apps/desktop/release
```

`pnpm engine:build` rebuilds only what is missing (`--force` to rebuild Forge, `--skip-cli` to skip
the Forge desktop jar used by the CLI cross-check). `pnpm package` links a private Java runtime for
this computer's OS and CPU into the app, so installed copies need no Java; a different Java can be
chosen in Settings.

## Repository layout

```
engine/forge/           pinned upstream Forge (git submodule) — never modified
engine/forge.pin.json   tag + commit the build verifies
engine/bridge/          Java bridge: JSON-RPC server, headless GUI adapter, simulation runner
apps/desktop/           Electron app: main (engine pool, scheduler, IPC), preload, React renderer, e2e
packages/domain/        shared schemas (protocol, game state, decisions, simulations) and deck formats
packages/database/      SQLite (node:sqlite) schema, migrations and repositories
packages/engine-client/ engine process client and Forge CLI wrapper
packages/analytics/     statistics: Wilson intervals, hypergeometric, matchup, card and deck analysis, house rules
packages/card-data/     card roles, collection CSV/text formats, Scryfall image URLs
resources/decks/        example decks: the owner's Blue Tempo and Dark Dreams, plus two opponents
fixtures/               recorded engine output used by tests
docs/                   user guides, architecture, protocol, methodology, spike report, ADRs, backlog
scripts/                bootstrap, engine build/stage, spike report
```

## Example decks

`resources/decks/` holds four 60-card decks. **Blue Tempo and Dark Dreams are the owner's lists**
(supplied 2026-11-27). Printings default to each card's earliest set, and the quantities of Ray of
Command, Dark Ritual and the dual lands are still to be checked against the physical decks.
**Azorius Control and Green Aggro are representative opponents**, not copies of anyone's actual
decks. Archetypes and provenance live in `resources/decks/decks.json`.

## Principles

Forge decides every rule question; TypeScript never does. Everything runs locally with no accounts
or cloud services. Results record the exact Forge commit. Statistics never count timeouts or engine
errors as losses. See [`AGENTS.md`](AGENTS.md) for contributor rules.

## License

GPL-3.0-or-later, matching Forge. See [`LICENSE`](LICENSE). Magic: The Gathering card names, text
and artwork are property of Wizards of the Coast; Mana Lab does not redistribute card artwork.
