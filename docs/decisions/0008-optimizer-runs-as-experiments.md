# ADR 0008: Deck optimization runs as hidden experiments over immutable candidate versions

## Status

Accepted (Phase 5).

## Context

Spec 13 asks for collection-constrained deck optimization: one-card substitutions, successive
halving, multi-opponent objectives, independent validation and recommendations that can be saved.
Every game must reference an immutable deck version and record the Forge commit (AGENTS.md 7); no
result may be fabricated (AGENTS.md 4); Forge alone decides legality (AGENTS.md 1).

## Decision

* **Phases are experiments.** The baseline, every halving stage and the validation are ordinary
  `variant_comparison` experiments run by the existing `ExperimentScheduler`, tagged with
  `experiments.optimization_id` and hidden from the Laboratory list. They inherit batching,
  persistence per game, worker replacement, cancel/resume and the experiment report (with links
  from the optimization page).
* **Candidates are immutable versions** of a hidden deck per run (`decks.kind = 'optimizer'`,
  archived), so they stay out of the deck list and collection allocation. Identical content reuses
  the existing version. The saved recommendation is a new version of the user's deck.
* **Bookkeeping, not results, is stored with the run.** `optimizations.state_json` names rounds,
  candidates, eliminations and experiment ids; every win rate shown is recomputed from
  `simulation_results`.
* **Legality**: candidates pass the user's house rules and then Forge's `decks.validate` before they
  play. Constraints (colors, roles, mana sources, collection copies) only filter and order.
* **Ordering heuristic**: card observations from the current deck's games (win rate when drawn vs
  not, cast conversion, shrunk toward zero with few games) choose which cuts to try first. They are
  documented as correlations.
* **Seeds**: separate seed ranges per phase (`seedOffset`), shared seeds within a stage.
* **Verdict statistics**: Newcombe interval per opponent; weighted Agresti–Caffo interval across
  opponents (the plain Wald interval called 0/4 → 2/4 an improvement in testing). The verdict uses
  validation games only.

## Consequences

* A run can be inspected at any depth with existing screens and survives restarts.
* Candidate versions accumulate in hidden decks; they are small (one row per card line) and are
  what makes every recorded game traceable.
* Local search with one change per round is deliberately simple (spec 13.3). A change may swap
  up to four copies of one card for as many of another (*Copies per change*, off by default);
  changes to several different cards still need more rounds or a future search strategy.
