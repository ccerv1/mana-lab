# Architecture

Mana Lab is a local-first desktop application. Forge is the sole authority on Magic rules; the
TypeScript code displays, schedules, stores and analyses, but never decides legality or resolution.

```
┌─────────────── Electron renderer (React) ── planned, Phase 1+ ───────────────┐
│ collection · deck builder · battlefield · laboratory · replay · settings    │
└───────────────▲──────────── typed IPC (preload / contextBridge) ────────────┘
                │
┌───────────────┴─────────── Electron main process ── planned ────────────────┐
│ engine lifecycle · simulation scheduler · persistence (SQLite) · images      │
│                                                                              │
│   @mana-lab/engine-client   EngineClient (JSON-RPC over stdio, Zod-validated)│
│   @mana-lab/analytics       Wilson CIs, hypergeometric, matchup & card stats │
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
* **Interactive game:** one dedicated bridge process.
* **Simulation workers:** N long-lived bridge processes, each running sequential games. The JVM and
  card database load once (~2–4 s); a game then costs ~1.4 s.
* The main process spawns workers with argument arrays (no shell), gives each a private
  `user.home` for Forge's profile files, and kills them on shutdown or when unhealthy.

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
| Forge | card implementations, legality, abilities, rules, AI, game events |
| Scryfall (planned) | artwork, printings, identifiers, descriptive metadata |
| Mana Lab | collection ownership, deck versions, experiments, statistics |

## Packages

| Path | Status |
|---|---|
| `engine/forge` | pinned upstream submodule (`forge-2.0.16`) |
| `engine/bridge` | Java bridge (Maven), JUnit tests |
| `packages/domain` | schemas and deck formats, unit + contract tests |
| `packages/engine-client` | engine process client, Forge CLI wrapper, real-engine integration tests |
| `packages/analytics` | statistics, unit tests |
| `packages/database`, `card-data`, `optimizer`, `ui`, `apps/desktop` | not started (Phase 1+) |
