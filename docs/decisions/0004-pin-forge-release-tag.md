# ADR 0004 — Pin Forge to a release tag via a shallow submodule

Status: accepted (Phase 0)

## Decision
`engine/forge` is a git submodule pinned to `forge-2.0.16`
(`583714b8bfbd9cb04f8bc39ad95861190caf7691`), recorded in `engine/forge.pin.json`, which the build
script verifies before building. The bridge bakes the commit into its jar and reports it in
`EngineCapabilities.forgeCommit`; every game and simulation result stores it.

## Consequences
+ Reproducible builds; results are attributable to an exact engine.
+ Upgrading Forge is an explicit change: bump the submodule and pin file, rebuild, rerun
  `pnpm test:engine`, `pnpm test:integration` and `pnpm spike`, review the card regression suite.
