# Mana Lab

A local-first desktop laboratory for playing, simulating, analysing and optimizing Magic: The
Gathering decks — with the [Forge](https://github.com/Card-Forge/forge) rules engine as the sole
authority on the rules.

**Status: Phase 0 (Forge integration spike) complete.** The engine bridge, protocol, TypeScript
engine client and analytics are in place and tested against the real engine. The Electron
application (Phase 1) has not been started. Read [`docs/forge-integration.md`](docs/forge-integration.md)
for the evidence and findings.

## What works today

- Forge `forge-2.0.16` built from a pinned submodule, unmodified.
- **Batch simulation** of AI-vs-AI games through a long-lived Java bridge: balanced starting seats,
  seeds, turn limits and timeouts reported distinctly, per-card telemetry. ~42 games/min on one
  worker, ~63 games/min on four (4 vCPUs).
- **Interactive play** through Forge's own human controller: Human vs AI, hot-seat Human vs Human
  and spectated AI vs AI, driven entirely by JSON decisions (priority, mulligan, targets, mana
  payment, X costs, attackers, blockers, …) with hidden information filtered by Forge's visibility
  rules.
- A TypeScript client that validates every message with shared Zod schemas, plus Wilson confidence
  intervals, exact opening-hand probabilities and matchup/card reports.
- The upstream `forge sim` command wrapped and parsed as an independent cross-check.

## Requirements

- Node.js ≥ 22.12 and pnpm 10
- JDK 17+ (tested with OpenJDK 21) and Maven 3.9
- ~3 GB free disk for the Forge checkout and build

## Getting started

```bash
pnpm install
```

```bash
pnpm bootstrap        # fetch the pinned Forge submodule and build Forge + the bridge (~5 min first time)
```

```bash
pnpm test             # TypeScript unit and contract tests (no Java needed)
```

```bash
pnpm test:engine      # JUnit tests for the bridge (uses the real card database)
```

```bash
pnpm test:integration # real-engine tests: simulation, a genuine human decision, hidden info, cancellation
```

```bash
pnpm spike            # benchmark + evidence run; writes docs/spike/phase0-results.json
```

`pnpm engine:build` rebuilds only what is missing (`--force` to rebuild Forge, `--skip-cli` to skip
the Forge desktop jar used by the CLI cross-check). `pnpm dev`, `pnpm build` and `pnpm package`
arrive with the Electron app in Phase 1.

## Repository layout

```
engine/forge/           pinned upstream Forge (git submodule) — never modified
engine/forge.pin.json   tag + commit the build verifies
engine/bridge/          Java bridge: JSON-RPC server, headless GUI adapter, simulation runner
packages/domain/        shared schemas (protocol, game state, decisions, simulations) and deck formats
packages/engine-client/ engine process client and Forge CLI wrapper
packages/analytics/     statistics: Wilson intervals, hypergeometric, matchup and card reports
resources/decks/        example decks (Blue Tempo and Dark Dreams are placeholders, see below)
fixtures/               recorded engine output used by tests
docs/                   architecture, protocol, methodology, spike report, ADRs, backlog
scripts/                bootstrap, engine build, spike report
```

## Example decks

`resources/decks/` holds four 60-card decks built around the cards named in the specification.
**Blue Tempo and Dark Dreams are placeholders** until the real deck files are supplied and reconciled
with the physical collection; **Azorius Control and Green Aggro are representative opponents**, not
copies of anyone's actual decks.

## Principles

Forge decides every rule question; TypeScript never does. Everything runs locally with no accounts
or cloud services. Results record the exact Forge commit. Statistics never count timeouts or engine
errors as losses. See [`AGENTS.md`](AGENTS.md) for contributor rules.

## License

GPL-3.0-or-later, matching Forge. See [`LICENSE`](LICENSE). Magic: The Gathering card names, text
and artwork are property of Wizards of the Coast; Mana Lab does not redistribute card artwork.
