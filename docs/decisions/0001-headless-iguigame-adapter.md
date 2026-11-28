# ADR 0001 — Interactive play through a headless IGuiGame adapter

Status: accepted (Phase 0)

## Context
The spec offered two bridge approaches: reuse Forge's remote GUI protocol, or implement a headless
`IGuiGame`. Forge's network protocol (`forge.gamemodes.net`) is Netty with Java object
serialization of `GameView` graphs, tracker-compressed references, delta packets and serialized
lambdas. A TypeScript client cannot speak it without re-implementing Java serialization.

## Decision
Implement `BridgeGuiGame extends AbstractGuiGame` in a separate Maven module. Human seats keep
Forge's stock `PlayerControllerHuman`; the adapter turns prompts (input + selection + buttons) and
blocking questions into JSON `DecisionRequest`s, and replays answers as GUI clicks on a dedicated
Forge event thread. `ProtocolMethod` is used as the checklist of GUI calls to cover.

## Consequences
+ No Forge modifications; Forge's own input classes validate every action.
+ JSON shapes are ours and stable across Forge releases (only the adapter must track API changes).
- The adapter depends on Forge GUI internals (`Selection`, `InputProxy`, input class names); a
  Forge upgrade requires re-running the integration suite.
- Combat damage division is limited to Forge's recommended assignment until Forge-side validation
  of manual assignments is wired up.
