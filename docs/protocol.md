# Engine protocol (v0.1.0)

Newline-delimited JSON-RPC 2.0 over the bridge process's stdin/stdout. Stdout carries protocol
messages only; Forge's own diagnostics are redirected to stderr. The protocol is versioned
independently of the application (`protocolVersion` in capabilities). TypeScript schemas:
`packages/domain/src/{protocol,game,simulation}.ts`. Every message is validated on receipt.

Null-valued fields are always present on the wire (`"winnerSeat": null`), never omitted.

## Lifecycle

1. Spawn `java -Xmx… -Duser.home=<forge-home> -jar mana-lab-bridge.jar` (argument array, no shell).
2. `engine.initialize {assetsDir, lazyCardScripts?}` → `EngineCapabilities` (also sent as `engine.ready`).
3. Use `game.*` or `simulation.*`. **One running game or simulation per process.**
4. `engine.shutdown` → process exits. The client kills it if it does not exit within a grace period.

## Methods

| Method | Params | Result |
|---|---|---|
| `engine.initialize` | `{assetsDir, lazyCardScripts?}` | `EngineCapabilities` |
| `engine.capabilities` | – | `EngineCapabilities` |
| `engine.health` | – | `{ready, heapUsedMb, heapMaxMb, activeGames, activeSimulations}` |
| `engine.shutdown` | – | `{}` |
| `cards.resolve` | `{names: string[]}` | `CardResolution[]` (Forge name, supported, default set, mana cost — `null` for lands —, mana value, colors in WUBRG order, type line, Oracle text). Descriptive only. |
| `cards.catalog` | `{offset, limit ≤ 5000}` | `{total, offset, cards: CatalogCard[]}` — Forge's whole card database, paged and sorted by name. Each card: name, layout, mana cost, mana value, colors, color identity, type line, Oracle text, power/toughness, faces, land/basic/creature flags, ability API names (`Counter`, `Destroy`, `ChangeZone:Battlefield>Hand`, …), keywords, mana production (`produces` WUBRGC/`any`, `tapAbility`, `ritual`, `conditional`), copy limit from `DeckFormat` (`"any"`, a number or `null`), and printings (set code, collector number, rarity, artist). Needs an engine initialized with `lazyCardScripts: false` (fails with `UNSUPPORTED` otherwise; capability `cardCatalog`). Descriptive only. |
| `cards.sets` | – | `CardSet[]` (code, name, release date, type, Scryfall code) |
| `decks.validate` | `{deck: dckText}` | `DeckValidation` (Forge's verdict: unsupported cards, Constructed conformance) |
| `game.create` | `CreateGameInput` | `GameDescription` (seat → playerId) |
| `game.start` | `{gameId}` | `GameDescription` |
| `game.describe` | `{gameId}` | `GameDescription` |
| `game.getState` | `{gameId, viewer?}` | `GameState` for the session perspective (or an allowed `viewer`) |
| `game.submitDecision` | `{gameId, response: DecisionResponse}` | `{accepted, decisionId}` |
| `game.setupState` | `{gameId, state}` | `{applied}` — replaces the board with a Forge game state (Forge's puzzle / developer-mode format: `humanhand=...`, `aibattlefield=Island\|Id:10;...`, `activephase=MAIN1`; "human" is seat 0, "ai" seat 1). Allowed only while a human player holds priority, like Forge's developer mode. Used by the card-interaction regression scenarios (capability `stateSetup`); not exposed in the desktop app. Forge's list of highlighted actionable cards is not refreshed after a setup; clicking a card still works. |
| `game.concede` | `{gameId, playerId}` | `{}` (human seats only) |
| `game.cancel` | `{gameId}` | `{}` |
| `game.setPlayback` | `{gameId, paused?, delayMs?, step?}` | `{paused, delayMs}` (spectated games) |
| `game.setPriorityStops` | `{gameId, playerId, ownTurn: Phase[], opponentTurn: Phase[]}` | `GameDescription` |
| `simulation.start` | `SimulationBatchInput` | `SimulationStatus` |
| `simulation.cancel` | `{simulationId}` | `SimulationStatus` |
| `simulation.getStatus` | `{simulationId}` | `SimulationStatus` |

`cards.search` from the specification is not implemented by the engine (capability
`cardSearch: false`): the desktop app imports `cards.catalog` into SQLite once per Forge commit and
searches locally (ADR 0006). Schemas: `packages/domain/src/catalog.ts`.

## Notifications

| Notification | Payload |
|---|---|
| `engine.ready` | `EngineCapabilities` |
| `game.stateChanged` | `{gameId, state: GameState}` — throttled to ≤10/s, always sent before a decision and at the end |
| `game.decisionRequested` | `DecisionRequest` |
| `game.decisionRejected` | `{gameId, decisionId, playerId, reason}` — Forge refused a replayed click; a fresh decision follows |
| `game.event` | `GameEvent` (normalized Forge event, perspective-filtered) |
| `game.message` | `{gameId, playerId, title, message, level}` — Forge informational text (e.g. invalid block explanation) |
| `game.reveal` | `GameReveal` `{gameId, playerId, message, items, cardInstanceIds}` — Forge revealing cards to that player (validated with `GameRevealSchema`). Interactive games disable Forge's "AI can't play these cards well" notice, which would name cards in the AI's library. |
| `game.completed` | `GameCompleted` |
| `simulation.progress` | `SimulationStatus` |
| `simulation.gameCompleted` | `SimulationGameResult` |
| `simulation.completed` | `SimulationStatus` |

## Identifiers

`p<id>` players, `c<id>` card instances, `s<id>` stack items — Forge's own ids, prefixed so the type
is visible. Ids are stable within a game.

## Decisions

```ts
interface DecisionRequest {
  decisionId: string; gameId: string; stateRevision: number; playerId: string;
  kind: DecisionKind; prompt: string; options: DecisionOption[];
  minSelections?: number; maxSelections?: number; minValue?: number; maxValue?: number;
  cancellable: boolean;
  interaction: 'prompt' | 'dialog';
  metadata: Record<string, unknown>;
}
```

* `stateRevision` equals the revision of the `game.stateChanged` sent immediately before the
  decision. A response must echo it.
* At most one open decision per player. A newer decision supersedes an older one; answering the
  older one fails with `StaleDecision`. When Forge redraws an open prompt with different content
  (message, buttons, options), the bridge publishes it again as a new decision; an identical redraw
  is not republished.
* `metadata.forgeInput` names the Forge input class (for anonymous subclasses, the nearest named
  superclass, e.g. the cleanup discard is `InputSelectCardsFromList`).
* `game.concede` takes effect immediately when the player has an open decision (Forge's game thread
  is waiting for them); otherwise it is applied the next time Forge waits for that player, so
  Forge's state is never changed while its game thread is running.
* `choose_number` for X costs comes with Forge's bound, which is effectively unbounded
  (`2^31-1`); clients should offer a free number field. Very large X values make Forge's payment
  checks slow.
* In `GameState`, `manaCost` is `null` for cards without a mana cost (lands), as in
  `cards.resolve` and `cards.catalog`.

### `interaction: "prompt"` — Forge interactive inputs

Options are what Forge marks as clickable: `button:ok` / `button:cancel` (labels from Forge, e.g.
"Keep"/"Mulligan", "Play"/"Draw", "OK"/"End Turn", "Auto"/"Cancel", "OK"/"Alpha Strike"; `disabled`
when Forge disabled the button), `card:c<id>`, `player:p<id>`, `stack:s<id>`, `mana:<W|U|B|R|G|C>`.
`selectedOptionIds` is replayed **in order** as clicks, so one response can carry a sequence:

```jsonc
// declare two attackers and confirm
{"decisionId":"d31","stateRevision":96,"selectedOptionIds":["card:c54","card:c12","button:ok"]}
// block: select the attacker, then the blocker, then confirm
{"decisionId":"d40","stateRevision":120,"selectedOptionIds":["card:c12","card:c81","button:ok"]}
```

For `priority` and `pay_cost`, `metadata.acceptsAnyVisibleCard` is true: the client may click any
card the player can see, as in Forge's own GUI; Forge decides what it means.

If the same prompt is still open after the clicks (e.g. one attacker selected), a new decision with
the updated state is published. `metadata.previousActionRejected`/`rejectionReason` explain refusals.

| `kind` | Forge input |
|---|---|
| `priority` | `InputPassPriority` (options: OK = pass, Cancel = end turn, actionable cards) |
| `mulligan` | `InputConfirmMulligan`, `InputLondonMulligan` |
| `confirm` | `InputConfirm` (e.g. play or draw) |
| `choose_attackers` | `InputAttack` (+ opponents as defenders) |
| `choose_blockers` | `InputBlock` (+ current attackers) |
| `choose_targets` | `InputSelectTargets`, `InputSelectStackItems` |
| `pay_cost` | `InputPayMana*` |
| `choose_cards` | `InputSelectCardsFromList`, `InputSelectEntitiesFromList`, convoke/improvise |
| `choose_option` | anything else (`metadata.forgeInput` names the class) |

### `interaction: "dialog"` — Forge blocking questions

| `kind` | Answer field | Forge call |
|---|---|---|
| `choose_cards` / `choose_option` | `selectedOptionIds` within `[minSelections, maxSelections]` | `getChoices`, `one`, `oneOrNone`, `many`, `chooseSingleEntityForEffect`, `chooseEntitiesForEffect`, `getAbilityToPlay`, `showOptionDialog` |
| `order_items` | `selectedOptionIds` in the desired order | `order`, `manipulateCardList` |
| `choose_number` | `numberValue` in `[minValue, maxValue]` | `getInteger` (X costs) |
| `confirm` | `confirmed` or `selectedOptionIds: ["yes"|"no"]` | `confirm`, `showConfirmDialog` |
| `input_text` | `textValue` | `showInputDialog` without options |
| `assign_damage` (combat) | `assignments: {targetId: amount}` totalling `metadata.damage`, or `selectedOptionIds: ["auto"]` (Forge's recommendation) / `["skip"]` (assign another attacker first) | `assignCombatDamage`; `metadata.targets` lists blockers (`t0`, `t1`, …) in Forge's damage order and `defender` when the attacker tramples or may divide its damage, `metadata.lethal` Forge's lethal amount per target (deathtouch: 1), `metadata.ordered` whether the order binds. The bridge rejects (`-32002`) an assignment that gives damage past a blocker without lethal damage, as Forge's own dialog does |
| `assign_damage` (divide) | `assignments: {optionId: amount}` totalling `metadata.amount` | `assignGenericAmount` |

`cancelled: true` is accepted only when `cancellable` is true.

## Errors

| Code | Meaning |
|---|---|
| -32700 | Parse error (response id is `null`) |
| -32600 | Invalid request |
| -32601 | Method not found |
| -32602 | Invalid params |
| -32603 | Internal error (bridge bug; details on stderr) |
| -32000 | Engine not initialized |
| -32001 | Unknown game / simulation / viewer |
| -32002 | Stale decision (unknown, already answered, superseded, or wrong `stateRevision`) |
| -32003 | Invalid decision (wrong player, unoffered or disabled option, constraint violated) |
| -32004 | Unsupported (e.g. more than two players) |
| -32005 | Busy (a game or simulation already runs in this process) |
| -32006 | Deck invalid (data: the `DeckValidation` report) |

## Simulation batches

```ts
interface SimulationBatchInput {
  simulationId?: string;
  decks: [{id, deck}, {id, deck}];          // Forge .dck text of immutable deck versions
  games: number; gameIndexOffset?: number;  // contiguous game indices; seeds and starting seats derive from the index
  startingPlayer?: 'alternating' | 'random';
  baseSeed?: number | null;                 // game i uses baseSeed + i
  maxTurns?: number | null;                 // exceeded => outcome "turn_limit"
  gameTimeoutMs?: number;                   // exceeded => outcome "timeout" (never a draw)
  aiProfiles?: [string | null, string | null];
  cardTelemetry?: boolean;                  // default true: per-card stats (below)
  recordGameIndices?: number[];             // these games also return `log` (below)
}
```

A recorded game's `simulation.gameCompleted` result carries
`log: {events: GameEvent[], snapshots: [{afterSequence, state: GameState}], truncated}`: every
normalized engine event (sequence numbers from 1) and a board snapshot at each step change and at
the end. Recorded simulation games are AI-versus-AI, so both hands are shown. Capped at 20,000
events and 2,000 snapshots (`truncated`).

With card telemetry each player result has `cards: {[name]: CardGameStat}` (spec 12.2):

| Field | Meaning |
|---|---|
| `drawn`, `openingHand` | copies drawn (opening hand included), copies in the opening hand |
| `cast`, `landsPlayed` | spells cast, land plays |
| `resolved` | cast spells that resolved; countered or fizzled spells do not count |
| `castTurnSum` | sum of the global turn numbers of the casts (`/ cast` = average cast turn) |
| `damageToPlayers`, `damageToCreatures` | damage the card dealt to the opponent and to the opponent's creatures, counted only while its owner controlled it (stolen permanents and copies are not attributed) |
| `unusedAtEnd` | copies still in hand when the game ended |

Life gained, extra cards drawn, discards, removal and counters have no reliable source in Forge's
events and are not attributed. Results recorded by earlier bridges lack the last five fields.

Outcomes: `win`, `draw`, `turn_limit`, `timeout`, `error`, `cancelled`. If a game thread cannot be
stopped after a timeout, the batch ends with `workerHealthy: false` and the process must be replaced.
