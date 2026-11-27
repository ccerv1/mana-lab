# ADR 0003 — One running game or simulation per engine process

Status: accepted (Phase 0)

## Context
Forge holds process-wide static state: the card database, preferences, the global `MyRandom`,
AI profile caches. Concurrent games in one JVM would share the random source and preferences.

## Decision
A bridge process runs at most one game or simulation at a time (`Busy` error otherwise).
Parallelism comes from multiple bridge processes. Measured: 4 workers × ~850 MB RSS, 1.5× throughput
over one worker on 4 vCPUs.

## Consequences
+ Isolation and seed reproducibility per game index.
- Memory scales with worker count; default workers should be conservative (cores/2) and
  configurable, with heap per worker in settings.
