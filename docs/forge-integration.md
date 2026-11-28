# Forge integration — Phase 0 spike report

Status: **Phase 0 acceptance criteria met.** Evidence is reproducible with `pnpm spike` (writes
[`docs/spike/phase0-results.json`](spike/phase0-results.json)) and the real-engine test suites
(`pnpm test:integration`, `pnpm test:engine`).

All numbers below were measured on a 4-vCPU Linux container (OpenJDK 21, 15 GB RAM). They are
measurements of this environment, not promises for user hardware.

> The Phase 0 measurements below were taken with **placeholder** Blue Tempo and Dark Dreams lists
> assembled from the key cards named in the specification. The owner's real lists replaced them in
> Phase 1 (`resources/decks/`); the win rates here therefore describe engine behaviour, not the real
> decks. Azorius Control and Green Aggro are representative opponents.

## 1. Pinned upstream

| | |
|---|---|
| Repository | `https://github.com/Card-Forge/forge` |
| Pin | release tag `forge-2.0.16`, commit `583714b8bfbd9cb04f8bc39ad95861190caf7691` |
| How | git submodule at `engine/forge` (shallow), recorded in `engine/forge.pin.json` |
| Build | Maven, `maven.compiler.release=17`; builds and runs on JDK 21 |
| Modifications | **none** — `engine/patches/` is empty; everything lives in `engine/bridge` |

Building `forge-gui-desktop` and its dependencies (`forge-core`, `forge-game`, `forge-ai`, `forge-gui`)
from a clean `~/.m2` took about 5 minutes. The bridge only needs `forge-gui` and below.

### Runtime resources

Forge reads everything from an *assets directory* containing `res/` (`engine/forge/forge-gui/`):
card scripts (`res/cardsfolder`, ~34,000 cards), editions, token scripts, AI profiles (`res/ai`),
formats, languages. Images are not needed. Forge also creates a user profile directory under
`user.home` (`~/.forge`, `~/.cache/forge`); Mana Lab isolates it by launching Forge with
`-Duser.home=<app data>/forge-home`.

## 2. Path A — Forge's `sim` command

Validated flags (from `SimulateMatch.argumentHelp`, 2.0.16):

```
java -jar forge-gui-desktop-2.0.16-jar-with-dependencies.jar sim \
  -D <deck dir> -d blue-tempo.dck dark-dreams.dck -n 100 -q [-s seed] [-c clockSeconds] [-a profileA profileB] [-mc on|off|max]
```

It must run with the working directory set to the assets directory (Forge resolves `res/` relative
to the CWD for release builds).

**Result:** 100/100 games completed, 0 errors, 170 s wall time including ~6 s startup (1.6 s/game
average, 1.4 s median, 5.9 s max), peak RSS 1.5 GB at `-Xmx2g`. Output is parsed by
`ForgeCliOutputParser` (`packages/engine-client/src/forge-cli.ts`), tested against the recorded run
in `fixtures/simulations/forge-cli-sim-100-quiet.txt`.

Semantics of the upstream command that make it unsuitable as the primary experiment runner:

1. **All games run in one `Match`.** From game 2 on, the previous game's loser chooses who plays
   first, and Forge's AI always chooses to play. The starting seat is therefore correlated with the
   previous result, which biases on-the-play/on-the-draw statistics.
2. **A clock timeout is reported as a draw** ("Stopping slow match as draw"), so failures are
   indistinguishable from real draws.
3. **Output is human-oriented text**; there is no per-player detail (mulligans, final life) or
   per-card telemetry.
4. **`forge.view.Main` initializes Sentry crash reporting with a hard-coded DSN.** The wrapper
   overrides `SENTRY_DSN` with a local black hole so nothing leaves the machine. The bridge never
   initializes Sentry at all.

Path A is kept as an independent cross-check (`runForgeCliSimulation`). Experiments use path B's
structured simulation.

## 3. Path B — the bridge

### 3.1 Remote protocol: investigated and rejected

Forge's network play (`forge.gamemodes.net`: `ProtocolMethod`, `ProtocolGuiGame`, `NetGuiGame`,
`IRemote`, `CompatibleObjectEncoder`/`CObjectOutputStream`) is Netty carrying **Java object
serialization**: `GameView`/`CardView` graphs with tracker-based reference compression, delta
packets, and serialized lambdas (`FSerializableFunction`). A TypeScript client would need to
implement Java serialization and Forge's `TrackableSerializer`. Not viable.

It is, however, the right *shape*: the server side is "an `IGuiGame` whose calls go over the wire"
and the client side is "an `IGameController` whose calls come back". `ProtocolMethod` enumerates
exactly the surface a client must cover, so it served as the checklist for the adapter.

### 3.2 Chosen approach: headless `IGuiGame` adapter over JSON-RPC

```
Electron main ──NDJSON JSON-RPC (stdio)──▶ Bridge JVM
                                            ├─ JsonRpcServer (reader thread + worker pool)
                                            ├─ BridgeService (engine.*, decks.*, cards.*, game.*, simulation.*)
                                            ├─ HeadlessGuiBase (IGuiBase; "EDT" = forge-edt thread)
                                            ├─ GameSession  ── game thread ── Forge Match/Game
                                            │    └─ BridgeGuiGame (IGuiGame per human seat)
                                            │         └─ PlayerControllerHuman (stock Forge)
                                            └─ SimulationRunner ── sim-game thread ── Forge Match/Game (AI vs AI)
```

Human seats use Forge's **unmodified `PlayerControllerHuman`** — the same controller the desktop
and mobile clients use — so every human interaction (targeting, mana payment, combat declaration,
mulligans, X costs, ordering triggers) goes through Forge's own input classes and validation. The
bridge implements only the GUI side:

* **Interactive prompts** (`InputPassPriority`, `InputAttack`, `InputBlock`, `InputSelectTargets`,
  `InputPayMana*`, `InputConfirm*`, `InputSelect*FromList`, mulligans): Forge pushes a prompt
  message, button labels and a `Selection` (selectable cards, targets, chosen items, and the cards it
  considers *actionable* — e.g. playable lands and castable spells). The bridge publishes these as a
  `DecisionRequest` whose options are exactly those Forge supplied. The answer is replayed into Forge
  as the equivalent clicks (`selectButtonOk`, `selectCard`, `selectPlayer`, `useMana`, …) on the
  Forge event thread, and Forge accepts or rejects each click.
* **Blocking questions** (`getChoices`, `one`, `many`, `order`, `confirm`, `getInteger`,
  `chooseSingleEntityForEffect`, `getAbilityToPlay`, `assignGenericAmount`, …): the asking thread
  blocks on a future; the bridge publishes a `DecisionRequest`, validates the answer against the
  constraints Forge passed (count limits, ranges, totals) and returns the chosen Forge objects.

The TypeScript side never decides legality. A priority decision lists the actions Forge marked as
actionable; the client may also click any visible card (Forge decides what that means — exactly as
in Forge's own GUI), and Forge's rejection is reported back as `game.decisionRejected`.

### 3.3 Threading model (and two bugs found by testing it)

Forge's GUI contract is single-threaded: prompts are shown, and clicks delivered, on one "event
dispatch thread". `HeadlessGuiBase` provides it as a single-threaded executor (`forge-edt`).

* A decision is published by a task queued on `forge-edt` *when Forge sets the prompt text*. Forge
  draws a prompt (message, buttons, selection) within one EDT task, so the queued task always sees
  the finished prompt. Publishing earlier produced decisions with the previous prompt's options.
* `InputPayMana` pays asynchronously on a game-side thread and redraws the prompt when done. The
  bridge must not republish while `isActivatingManaAbility()` is true; before that fix a single
  spell produced ~40 duplicate payment prompts.
* Blocking questions may be raised *on* the EDT (e.g. choosing between a card's abilities during a
  click), so their answers complete futures directly instead of being queued behind the EDT.

### 3.4 Results

| Criterion | Evidence |
|---|---|
| Two custom decks complete games through Forge | 100/100 via Forge CLI; 100/100 via the bridge (single worker) and 100/100 across 4 workers |
| TypeScript receives a valid game result | `simulation.gameCompleted` / `game.completed`, Zod-validated (`packages/engine-client`) |
| A real game-state snapshot reaches TypeScript | `game.stateChanged`/`game.getState`, Zod-validated; fixture `fixtures/protocol/game-state-player.json` |
| A genuine interactive decision is accepted by Forge | Integration test chooses a land in TypeScript; Forge plays it (`land_played` event, card on the battlefield in the next snapshot). Decision round trip ≈ 25–30 ms |
| Full games | Human-vs-AI, hot-seat Human-vs-Human, and spectated AI-vs-AI games played to completion by scripted clients exercising priority, mulligan, play/draw, targets, mana payment, X costs, attackers, blockers |
| Stale / duplicate / wrong-player / unoffered answers | rejected (`-32002`, `-32003`); decision stays open |
| Cancellation while awaiting input | `game.cancel` → `game.completed {outcome: "cancelled"}` |
| Hidden information | Opponent hand absent from player-perspective state; opponent draws in the event stream carry no card name; spectator view hides both hands unless `revealHands` |
| Malformed protocol input | parse errors / unknown methods answered with JSON-RPC errors; the bridge keeps serving |

### 3.5 Simulation performance (bridge, Blue Tempo vs Dark Dreams, 100 games, alternating starts)

| | Single worker (`-Xmx2g`) | 4 workers (`-Xmx1536m` each) |
|---|---|---|
| Engine startup (card DB, lazy scripts) | 2.3 s | 8.1 s (4 in parallel) |
| Wall time | 143 s | 96 s |
| Throughput | 41.8 games/min | 62.7 games/min |
| Peak RSS | 824 MB | 796–876 MB per worker |

Scaling is sub-linear (1.5× on 4 cores) because Forge's AI already uses several threads per game.
Default worker count should be `max(1, cores/2)` until benchmarked on target machines. Long-lived
workers matter: per-game cost is ~1.4 s against a 2–4 s JVM + card database startup.

### 3.6 Reproducibility

With a base seed (game *i* uses `baseSeed + i` for Forge's `MyRandom`), **100/100 games were
identical** (winner, starting seat, turn count, final life, mulligans) between the single-worker run
and the 4-worker run in separate JVMs, despite the different CPU load. This is strong evidence but
not a guarantee: the AI has wall-clock budgets (`MATCH_AI_TIMEOUT`, Monte Carlo options) that could
diverge on slower machines. The capability flag `seededRandomness` stays `false` until verified on
target hardware; seeds are always recorded.

## 4. Findings and limitations

| Finding | Impact / handling |
|---|---|
| Forge removes a player from `game.getPlayers()` once they lose | Bridge snapshots seating at game creation (losers' final life was missing before) |
| Forge reports an unblocked attacker as "blocked by itself" in `GameEventBlockersDeclared` | Normalized to `unblockedAttackerIds` |
| Forge replaces the word "human" in player names with a (blank) preference | Bridge uses a `LobbyPlayerHuman` subclass that keeps names verbatim |
| Forge has engine-supported undo (`UndoManager`) | Disabled (`UI_UNDO_MODE=off`) until validated; candidate for live undo later (spec 15.2) |
| AI profiles available: `Default`, `Cautious`, `Reckless`, `Experimental`, `Hard`, `Hardest` (+ random) | Reported in capabilities; the spec's "Aggressive/Defensive/Control" labels do not exist and are not offered |
| The AI never cast Twiddle (drawn in 69 of 100 games, 0 casts) | Example of an AI limitation the card report surfaces; tracked separately from rules correctness |
| Manual combat-damage division needs Forge-side validation not yet wired | `assign_damage` offers Forge's recommended assignment (and "assign another first" when allowed); `manualDamageAssignment: false` |
| No explicit "card drawn"/"countered" events in Forge | Derived from zone changes (Library→Hand) and `spell_fizzled`; countered spells currently appear as stack→graveyard zone changes |
| Card search over the full database needs eager script loading (~+10 s) | `cardSearch: false`; search will use Scryfall metadata in the card-data package |
| Forge keeps static state (`MyRandom`, preferences, card DB) | One running game *or* simulation per bridge process; concurrency = more processes |
| Deck validation uses Forge's `Constructed` conformance (60 min, 4 copies) | House rules will be layered in TypeScript as *additional* restrictions only |

## 5. What this means for the roadmap

* The largest uncertainty — interactive play through Forge — is resolved without modifying Forge.
* Phase 1 (simulation desktop app) can use `EngineClient.runSimulation` directly; the scheduler only
  needs to split experiments into `{decks, games, gameIndexOffset}` batches per worker.
* Phase 3's battlefield can be built against `GameState` + `DecisionRequest`. Observed in scripted
  games: `priority`, `mulligan`, `confirm` (play/draw), `pay_cost`, `choose_targets`,
  `choose_number` (X costs), `choose_option`, `choose_attackers`, `choose_blockers` (including a
  real block: attacker click → blocker click → OK) and `assign_damage`. Wired but not yet exercised
  by the bundled decks: `choose_cards`, `order_items`, `input_text`. Each needs a card-specific
  regression scenario (spec 20.2) before Phase 3 sign-off.
* Per-card telemetry (drawn / opening hand / cast / land played) is already emitted per game.
