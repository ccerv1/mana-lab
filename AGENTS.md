# Guidance for coding agents

## Non-negotiables

1. **Forge is the only rules authority.** TypeScript must never decide whether a spell can be cast,
   whether a creature can attack or block, target legality, damage assignment, resolution, win/loss,
   or effect interactions. The bridge forwards options Forge offers and replays answers into Forge.
   If you need a rule answer, get it from Forge.
2. **Never modify `engine/forge`.** Put integration code in `engine/bridge`. A patch is a last
   resort and goes in `engine/patches/` with a documented reason.
3. **Validate every message** crossing the Java/TypeScript boundary with the schemas in
   `packages/domain`. Change the Java emitter, the schema and `docs/protocol.md` together, and
   refresh `fixtures/protocol` with `pnpm spike --interactive-only` (or a full `pnpm spike`).
4. **No fabricated results.** Mock data only in clearly labelled unit-test fixtures. Never present
   synthetic numbers as engine output. Timeouts/errors are never losses.
5. **Hidden information** is filtered in the bridge (`StateProjector`, `EventMapper`) using Forge's
   visibility rules. Never send an opponent's hidden cards to a player perspective.
6. **Local-first.** No network calls at runtime except optional Scryfall metadata/artwork downloads.
   No telemetry. Spawn subprocesses with argument arrays, never through a shell.
7. **Immutable deck versions**: every game and simulation references a deck version and records the
   Forge commit.

## Commands

| Command | What it does |
|---|---|
| `pnpm install` | install workspace dependencies |
| `pnpm bootstrap` | init the Forge submodule and build Forge + bridge |
| `pnpm engine:build` | rebuild the bridge (and Forge if missing) |
| `pnpm typecheck` | `tsc -b` over all packages |
| `pnpm test` | unit + contract tests (no Java) |
| `pnpm test:engine` | bridge JUnit tests (real card database) |
| `pnpm test:integration` | TypeScript ↔ real engine tests, card scenarios and the AI benchmarks (AI misses are reported in `test-results/ai-benchmarks.json`, never failures) |
| `pnpm spike` | benchmarks and evidence, refreshes protocol fixtures |
| `pnpm dev` | desktop app with hot reload |
| `pnpm test:e2e` | build the app and run the Playwright acceptance tests: laboratory, collection/deck builder, a full game against Forge AI, optimization, crash recovery and backup/restore (real engine; needs a display, `xvfb-run -a` on Linux) |
| `pnpm engine:stage [--verify] [--no-jre]` | copy the engine subset a packaged app needs into `apps/desktop/build/engine` and link a private Java runtime (`jre/`) with jlink |
| `pnpm package` / `pnpm package:dir` | stage the engine and build installers / an unpacked app for the current OS |

Run `pnpm typecheck && pnpm test` before every commit; run `pnpm test:engine && pnpm test:integration`
after any change under `engine/bridge`, `packages/engine-client` or `apps/desktop/src/main`, and
`pnpm test:e2e` after UI or IPC changes.

## Bridge internals you must respect

* One running game or simulation per bridge process (Forge static state).
* Forge GUI calls happen on `forge-edt` (see `HeadlessGuiBase`). Replay clicks there; never block it
  waiting for a client answer (dialog answers complete futures directly).
* Publish a prompt decision only after Forge finished drawing it (queued from `showPromptMessage`),
  and never while `InputPayMana.isActivatingManaAbility()` is true.
* `game.getPlayers()` drops players who lost — use the seating captured at game creation.
* Stdout of the bridge is protocol-only; Forge's `System.out` is redirected to stderr in `Main`.

## Desktop app rules

* The renderer never gets Node, filesystem or process access. Add capabilities as new preload
  methods with a channel in `src/shared/channels.ts` and a Zod input schema in `src/shared/api.ts`;
  validate in `src/main/ipc.ts`. File dialogs and writes happen in main.
* Main-process services (`engine-pool.ts`, `experiment-scheduler.ts`, `game-service.ts`,
  `deck-service.ts`, `catalog-service.ts`, `optimizer-service.ts`, `optimizer-report.ts`,
  `templates.ts`, `backup.ts`, `session-marker.ts`, `notices.ts`, `reports.ts`) must not import `electron`, so
  they stay testable under Vitest with the real engine.
* The optimizer only proposes and orders variants. Every candidate passes house rules and Forge's
  `decks.validate` before it plays, every rate it shows is recomputed from stored games, and a
  recommendation's verdict comes from the independent validation games only (ADR 0008).
* The battlefield renders Forge's decisions generically (ADR 0007): a click sends the option id
  Forge offered; never add per-card rules logic in the renderer. A dialog kind without a control
  must show the "unsupported decision" panel, never an automatic answer.
* Statistics shown in the UI come from `@mana-lab/analytics` over persisted engine results only.
* Card search, the collection and deck analysis read the local catalog imported from Forge
  (`cards.catalog`, ADR 0006). Scryfall is used for images only, through `ImageCache`; set
  `MANA_LAB_NO_IMAGE_DOWNLOADS=1` in tests.
* Status colors (good/warning/critical) are reserved for state and always carry an icon and label;
  deck A/B use the validated categorical pair (`--deck-a`, `--deck-b`).

## Conventions

* TypeScript strict mode, ESM, `.js` import suffixes, Zod for runtime types (`z.infer`).
* Java 17 language level, no new dependencies beyond what Forge already ships (Gson is used).
* Docs live in `docs/`; record significant decisions as ADRs in `docs/decisions/`.
