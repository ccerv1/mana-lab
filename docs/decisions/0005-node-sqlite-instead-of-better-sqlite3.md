# ADR 0005 — Built-in `node:sqlite` instead of better-sqlite3

Status: accepted (Phase 1)

## Context
The specification lists better-sqlite3. It is a native module: it must be compiled (or a prebuilt
binary downloaded) separately for Node's ABI (tests, scripts) and for Electron's ABI (the app), on
every OS we ship. Electron 45 bundles Node 24, which includes the synchronous `node:sqlite` module;
Node 22.13+ (used for tests) has it as well.

## Decision
`packages/database` uses `DatabaseSync` from `node:sqlite` behind a small `Database` wrapper
(`run/get/all/transaction`, migrations via `PRAGMA user_version`, WAL, foreign keys, busy timeout).

## Consequences
+ No native modules in the app: no electron-rebuild, no per-platform prebuilt binaries, simpler
  packaging and CI.
+ Same synchronous programming model as better-sqlite3.
- `node:sqlite` is still marked experimental in Node 22 (a warning is printed in tests) and "active
  development" in Node 24. The wrapper keeps the surface small so better-sqlite3 can be swapped in
  if an API change ever bites.
