# Architecture

Mana Lab is a local-first desktop application. Forge is the sole authority on Magic rules; the
TypeScript code displays, schedules, stores and analyses, but never decides legality or resolution.

```
┌─────────────────────── Electron renderer (React) ───────────────────────────┐
│ home · collection · decks · editor · play · replay · lab · optimize · settings│
└───────────────▲──────────── typed IPC (preload / contextBridge) ────────────┘
                │
┌───────────────┴─────────────── Electron main process ───────────────────────┐
│ EnginePool · ExperimentScheduler · GameService · DeckService · CatalogService│
│ OptimizerService · ImageCache                                                │
│ reports/exports · IPC                                                        │
│   @mana-lab/database        SQLite via node:sqlite, migrations, repositories │
│   @mana-lab/card-data       roles, collection import/export, image URLs      │
│                                                                              │
│   @mana-lab/engine-client   EngineClient (JSON-RPC over stdio, Zod-validated)│
│   @mana-lab/optimizer       substitutions, objectives, halving budgets       │
│   @mana-lab/analytics       Wilson CIs, hypergeometric, matchup, card & deck │
│   @mana-lab/domain          shared schemas: protocol, game, decisions, decks │
└───────────────▲──────────────────────────────────────────────────────────────┘
                │ newline-delimited JSON-RPC 2.0 (stdin/stdout), one JVM per worker
┌───────────────┴──────────── engine/bridge (Java) ───────────────────────────┐
│ JsonRpcServer · BridgeService · HeadlessGuiBase (forge-edt)                  │
│ GameSession + BridgeGuiGame (IGuiGame per human seat) · SimulationRunner     │
└───────────────▲──────────────────────────────────────────────────────────────┘
                │ in-process Java API
┌───────────────┴──────────── engine/forge (pinned, unmodified) ──────────────┐
│ forge-core · forge-game (rules) · forge-ai · forge-gui (PlayerControllerHuman)│
└──────────────────────────────────────────────────────────────────────────────┘
```

## Process model

* **One Forge runtime per JVM.** Forge keeps static state (card database, preferences,
  `MyRandom`), so a bridge process runs at most one game *or* one simulation at a time.
* **Interactive game:** one dedicated bridge process per game, started and stopped by
  `GameService` (ADR 0007).
* **Simulation workers:** N long-lived bridge processes, each running sequential games. The JVM and
  card database load once (~2–4 s); a game then costs ~1.4 s.
* The main process spawns workers with argument arrays (no shell), gives each a private
  `user.home` for Forge's profile files, and kills them on shutdown or when unhealthy.
* Packaged builds run the engine on the Java runtime linked into `resources/engine/jre` (jlink,
  only the modules the bridge needs); an explicit Java path in Settings overrides it
  (`docs/distribution.md`).

## Bridge threads

| Thread | Role |
|---|---|
| main | reads stdin, dispatches requests |
| `rpc-worker-*` | handle requests; never block on the game |
| `game-<id>` | runs `Match.startGame` for an interactive/spectated game |
| `sim-<id>` / `sim-game` | runs simulation batches, one game at a time with a timeout |
| `forge-edt` | Forge's "event dispatch thread": prompts are drawn and clicks replayed here |

The game thread blocks inside Forge whenever a human decision is needed. Decisions are answered
asynchronously: prompt answers are replayed on `forge-edt`; dialog answers complete a future the
asking thread waits on. Cancellation releases both kinds of wait.

## Data ownership (spec 8.1)

| Source | Responsibility |
|---|---|
| Forge | card implementations, legality, abilities, rules, AI, game events, and the card catalog (Oracle text, types, costs, printings, sets; ADR 0006) |
| Scryfall | card images only, downloaded on first view and cached locally |
| Mana Lab | collection ownership, deck versions, role overrides, house rules, experiments, statistics |

## Packages

| Path | Status |
|---|---|
| `engine/forge` | pinned upstream submodule (`forge-2.0.16`) |
| `engine/bridge` | Java bridge (Maven), JUnit tests |
| `packages/domain` | schemas and deck formats, unit + contract tests |
| `packages/engine-client` | engine process client, Forge CLI wrapper, real-engine integration tests |
| `packages/analytics` | statistics, deck analysis and house rules, unit tests |
| `packages/card-data` | role classification, collection CSV/text formats, Scryfall image URLs, unit tests |
| `packages/database` | SQLite schema (catalog with FTS5, collection, immutable deck versions, experiments, per-game results, per-card stats, played games with event logs and snapshots, recorded simulation logs), unit tests |
| `apps/desktop` | Electron app: main-process services, typed preload API, React renderer; real-engine scheduler tests and a Playwright e2e |
| `packages/optimizer` | candidate generation under constraints, objectives, successive-halving budgets and seeds; unit tests (ADR 0008) |

## Desktop app

* **Main process** (`apps/desktop/src/main`) owns the database and every engine process.
  `EnginePool` keeps a *utility* engine (deck validation, card metadata) and starts simulation
  workers on demand, each with its own Forge home and log file. `ExperimentScheduler` splits an
  experiment into batches of contiguous game indices, runs them on N workers, persists each game in
  its own transaction as it arrives, replaces crashed or unhealthy workers (retrying their missing
  games once), and supports cancel/resume. On quit, runs are interrupted (resumable) and all JVMs
  are stopped. `CatalogService` builds the local card catalog from a dedicated eager-loading engine
  on first start or when the Forge commit changes; `ImageCache` serves card images through the
  `manalab-img:` scheme from disk, downloading from Scryfall only when allowed. `GameService` runs
  interactive games (human vs AI, hot-seat, watched AI games) on a dedicated engine: it relays the
  bridge's perspective-filtered states, decisions and events to the renderer, forwards answers,
  and records each game (`games`, `game_players`, `game_events`: deck versions, Forge commit,
  outcome, full event log). Unfinished games are marked interrupted or failed, never lost.
  `OptimizerService` runs deck optimizations (ADR 0008): it proposes substitutions with
  `@mana-lab/optimizer`, stores each candidate as an immutable version validated by Forge, and runs
  the baseline, halving stages and validation as hidden experiments on the scheduler, resuming from
  its saved state after cancel or quit.
* **Preload** exposes one object, `window.manaLab`, with a fixed set of invoke channels and one
  event channel. No filesystem, shell or process access reaches the renderer.
* **IPC** inputs are validated with Zod in main (`src/shared/api.ts`); only the app's own frame may
  call. File dialogs and file writes happen in main.
* **Renderer**: React 19, TanStack Query for data, Zustand for live progress and routing,
  Tailwind CSS with semantic color tokens (dark and light), Plotly for charts (game length, mana
  curves). The battlefield renders Forge's prompts generically (message, buttons, clickable
  options) and one control per dialog shape; unknown dialog kinds are shown as unsupported. Deck analysis and house-rule checks run in the renderer from `@mana-lab/analytics` on
  catalog metadata; they are counts, never rules decisions.
  `contextIsolation`, `sandbox`, no `nodeIntegration`, strict CSP, navigation and new windows blocked,
  permission requests denied.
