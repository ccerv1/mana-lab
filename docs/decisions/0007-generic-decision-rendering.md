# ADR 0007: Render Forge's decisions generically; one engine process per interactive game

Date: 2026-11-27 · Status: accepted

## Context

Phase 3 needs a playable battlefield. Magic has thousands of cards whose choices could each get
their own UI (Fork's retargeting, Recall's discard count, Mirror Universe, ...). Writing that UI in
TypeScript would mean encoding rules knowledge in the renderer, which the project forbids (Forge
is the only rules authority).

The bridge already turns Forge's two kinds of human interaction into decisions (ADR 0001):
"prompt" decisions (Forge's interactive inputs: a message, up to two buttons and a set of
clickable objects) and "dialog" decisions (blocking questions with a fixed answer shape: choose
from a list, order, choose a number, confirm, enter text, divide an amount).

## Decision

* The battlefield renders **prompts generically**: Forge's message, Forge's button labels and
  enabled state, and every option Forge listed, both highlighted on the table and listed in the
  panel. A click sends exactly that option id; Forge interprets it. There is no per-card or
  per-kind logic beyond choosing where an option is drawn.
* **Dialogs** get one control per answer shape (list, ordering, number, yes/no, text, division).
  A dialog kind without a control is shown as an explicit "unsupported decision" with the Forge
  input name; nothing is answered automatically (spec 22, Phase 3 acceptance).
* Interactive games run on a **dedicated engine process** started per game (`GameService`),
  separate from the utility engine and simulation workers, because Forge allows one game per
  process. The main process relays the bridge's perspective-filtered states, decisions and events
  to the renderer and records the game (deck versions, Forge commit, outcome, event log).
* Hidden information stays a bridge responsibility: the renderer only ever receives projections
  for the recorded perspective. Forge options that would reveal hidden cards to a player (the
  "AI can't play these cards well" notice) are switched off through Forge's own `GameRules`.

## Consequences

* New cards and mechanics need no UI work as long as Forge expresses them through its standard
  inputs and dialogs. The full-game integration test (a seeded robot answering every decision from
  the offered options, with each of the owner's decks) guards this.
* The UI is plainer than a bespoke one: e.g. blocks are declared by clicking the attacker, then
  the blocker, as in Forge's own desktop client. Drag-and-drop can be layered on later by mapping
  gestures to the same option ids.
* Combat damage division among several blockers uses Forge's recommended assignment until a
  Forge-side validator for manual assignments is wired up.
* Starting a game costs a few seconds of engine start-up; in exchange a crash or stuck game never
  affects simulations or the utility engine.
