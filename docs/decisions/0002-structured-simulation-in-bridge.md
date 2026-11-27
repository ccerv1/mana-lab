# ADR 0002 — Structured simulations in the bridge; Forge `sim` as cross-check

Status: accepted (Phase 0)

## Context
Forge's `sim` command works (100/100 games) but plays all games in one Match (the previous loser
chooses to play first), prints timeouts as draws, emits human-oriented text, and initializes Sentry
with a hard-coded DSN.

## Decision
The bridge's `SimulationRunner` runs AI-vs-AI games with a fresh Match per game, an explicit
starting-seat policy, distinct `timeout`/`turn_limit`/`error` outcomes, per-player results and
per-card telemetry, streamed as `simulation.gameCompleted` notifications. The CLI wrapper
(`runForgeCliSimulation`) remains for cross-checking.

## Consequences
+ Statistics are not biased by Forge's match semantics; failures never count as losses.
+ No console parsing in the experiment path.
- Two code paths to keep working; the CLI path is test-covered only by its recorded fixture.
