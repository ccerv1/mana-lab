# Simulation methodology

How Mana Lab turns Forge AI-vs-AI games into statistics, and what those statistics do not mean.

## Games

* Each game is a fresh Forge `Match` (no carry-over between games).
* **Starting player:** `alternating` (game *i*: seat *i* mod 2 starts) or `random` (seeded when a
  base seed is given). Implemented by the coin-toss winner's choice — the AI is told whom to choose,
  exactly as a human winning the toss would choose. Head-to-head experiments default to alternating
  so both decks are on the play equally often.
* **Seeds:** with a base seed, game *i* seeds Forge's random source with `baseSeed + i`, so a game
  index identifies the same game across workers. Seeds are always recorded. Reproducibility was
  observed (100/100 identical games across processes) but is not guaranteed, because Forge's AI has
  wall-clock time budgets. Do not treat a seed as a replay.
* **Mulligans:** Forge's rules and Forge's AI mulligan decisions (London mulligan).
* **AI:** Forge's AI. Profiles are those shipped with the pinned Forge build.

## Outcomes

| Outcome | Counts as |
|---|---|
| `win` | a decisive game for the winner |
| `draw` | a real draw (e.g. both players lost simultaneously) |
| `turn_limit` | excluded — cut off by the experiment's turn limit |
| `timeout` | excluded — exceeded the time budget |
| `error` | excluded — engine exception |
| `cancelled` | excluded |

Excluded games are always reported with their counts; they are never counted as losses.

## Reported statistics

* **Win rate** = wins / decisive games (draws excluded from the denominator and reported
  separately as the draw rate over completed games).
* **Confidence intervals:** Wilson score, 95%.
* **On the play / on the draw:** win rate split by which seat took the first turn.
* **Game length:** mean, median and histogram of the final turn number over completed games
  (Forge counts turns globally: turn 10 means each player had about five).
* **Mulligan rate:** share of completed games in which the deck mulliganed at least once.

## Per-card telemetry

Per game and seat the bridge counts, per card name: copies drawn (opening hand + library→hand
moves after the game starts), copies in the opening hand, spells cast, land plays, cast spells
that resolved, the turns of the casts, damage dealt to the opponent and to the opponent's
creatures, and copies left in hand at the end. From these: draw frequency, opening-hand frequency,
cast frequency, cast conversion (copies used / copies drawn), resolution rate, average cast turn,
damage per game drawn, unused copies per game drawn, and win rate when drawn / cast / not drawn.

**Attribution is conservative** (spec 12.2): damage counts for a card only when Forge names it as
the source, while its owner controls it, and only against the opponent or the opponent's
creatures; stolen permanents, copies and self-damage are not attributed. Life gained, extra cards
drawn, discards, removal and counters carry no reliable source in Forge's events, so they are not
reported rather than guessed.

**These are correlations, not causal effects** (spec 12.4):

* expensive finishers look good "when cast" because they are cast in games already being won;
* defensive cards look bad because they are cast while losing;
* cards drawn late are over-represented in long games;
* the AI may misplay specific cards (the AI never cast Twiddle in the Phase 0 run).

Use card reports to form hypotheses, then test them with deck-variant experiments against the same
opponents, with independent validation runs for final recommendations (spec 13.5).

## Analytical shortcuts that do not need Forge

Opening-hand land counts and "seen by turn N" probabilities are exact hypergeometric values
(`@mana-lab/analytics`). "Seen by turn N" assumes one draw per turn (none on the play's first turn)
and ignores mulligans, card draw and library manipulation; anything about *casting* a card on time
under realistic play needs simulation.

## Comparing variants and optimizing

Deck optimization (`docs/optimization.md`, ADR 0008) compares variants with differences of win
rates: Newcombe's hybrid score interval per opponent and, across several opponents, a weighted
Agresti–Caffo interval. Search stages rank by point estimates; only the independent validation run
(fresh seeds, plus held-out opponents) decides whether a recommendation is an improvement.
