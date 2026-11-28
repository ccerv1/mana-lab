# Optimizing a deck (Phase 5)

**Optimize** searches for a better version of one of your decks against the opponents you choose,
using only the cards you allow (by default, copies you own that your other decks do not need).
Forge plays every game and validates every deck; Mana Lab only decides which variants to try and
how many games each one gets. The result is a concrete list of changes, with the games behind it,
that you can save as a new version of the deck.

## Setting it up

**Optimize → New optimization** (or **Optimize…** on a deck's page):

| Setting | Meaning |
|---|---|
| Deck to improve, version | The exact version the search starts from (the *baseline*). |
| Opponents (importance) | Decks the search optimizes against. "×2" counts an opponent twice in the average. |
| Held-out opponents | Played only in the final validation, never by the search. Shows whether a change helps only against the opponents it was tuned for. |
| Objective | *Average win rate* (by importance) or *worst matchup*. |
| Minimum win rate | Optional: candidates below it against any opponent rank after all the others. |
| New cards may come from | *My collection, copies my other decks don't use* (default), *any copies I own*, or *any card Forge supports*. |
| Basic lands are unlimited | Most players never record basics; on by default. |
| Swap with the sideboard | On by default: a card in the deck's sideboard may come into the main deck, and the cut copies go to the sideboard. Such a swap uses no further copies from your collection. Off: the sideboard is never changed. |
| Spell replacements | A new spell must share a role tag with the spell it replaces (default), be the same kind (creature or not), or anything. |
| Lands, minimum / maximum | Land count range for every candidate (default: the deck's count ±2). |
| Allowed colors | Colors a new card's color identity may use (default: the deck's). A new color also needs a mana source already in the deck. |
| Preferred sets | Optional set codes a new card must have a printing in (basic lands exempt). |
| Never add these cards | Names that are never added. |
| Keep every copy of (locked) | Cards that are never cut, e.g. both Howling Mines in Dark Dreams because you enjoy them. |
| Rounds | Most changes: each round makes one change, starting from the previous round's best deck. |
| Copies per change | *One copy* (default), or up to 2, 3 or 4: a change may then also swap several copies of one card for as many copies of another (−2 Psychic Venom +2 Power Sink), within the same collection, land and color limits. |
| Budget | Quick, Standard, Thorough (the spec's funnel) or Custom; see below. |

The side panel previews how many substitutions the constraints allow, the first few that would be
tried, and how many were ruled out by each constraint, before anything is played.

House rules (Settings) apply too: a candidate that breaks them is skipped. Forge then validates every
candidate deck (`decks.validate`); a deck Forge rejects never plays and is listed with Forge's reason.

## How the search works

1. **Baseline.** The starting deck plays every opponent. Its games give per-card observations.
2. **Candidates.** Every one-copy substitution the constraints allow: a spell for a spell, a land
   for a land, a spell for a land (more lands) or a land for one more copy of a spell already in the
   deck (fewer lands). Cuts whose draws coincided with losses or that were rarely cast are tried
   first, interleaved so the first *N* candidates cut *N* different cards; replacements that
   resemble the cut card come first. This only orders the hypotheses; games decide.
   With *Copies per change* above one, each pair is also tried with 2, 3 … copies while the deck
   has that many, the collection allows them, the land range holds and every color in use keeps a
   source. A multi-copy swap ranks just after the one-copy swaps that resemble the cut card as
   much, so a small first stage still covers different cuts one copy at a time; the counts of
   ruled-out substitutions describe the one-copy swaps.
   With *Swap with the sideboard*, a card in the sideboard always comes from there (up to the
   copies the sideboard holds) and the removed copies take its place; it ranks like a card the
   deck already plays. Either way, copies in the deck's own sideboard count as used by this deck
   when the collection is checked, so a candidate never needs more copies than you own.
3. **Successive halving.** Stage 1 gives each candidate a few games per opponent; the best part
   by win rate so far moves on to stage 2 with more games, and so on. The starting deck plays every
   stage with the same seeds as a reference.
4. **Round result.** If the best finalist beats the starting deck on the stage games, it becomes the
   next round's starting deck; otherwise the search stops (no improvement found).
5. **Independent validation.** The baseline and the final deck play every opponent, and every
   held-out opponent, on seeds the search never used. The recommendation is judged on these games
   only, because the search itself favours candidates that got lucky.

| Budget | Baseline | Stages (candidates × games per opponent) | Validation (per deck and opponent) |
|---|---|---|---|
| Quick | 100 | 12 × 40 → 3 × 160 | 300 |
| Standard | 200 | 32 × 50 → 8 × 200 → 2 × 800 | 1,000 |
| Thorough | 500 | 100 × 50 → 25 × 200 → 5 × 1,000 | 3,000 |

The form shows the most games a run can take; rounds that find no improvement end the run early,
and an estimated duration from this computer's measured speed (the median games per minute of
your recent completed experiments; 60 games/min, four workers on the reference machine, until
there are some). On the reference machine Quick takes about half an hour per opponent and round.

## Reading the result

* **Suggested changes**: the net cards to remove and add, and the net sideboard changes when
  cards were swapped with the sideboard.
* **Independent validation**: per opponent, the baseline's and the new deck's win rates with 95%
  intervals and the difference in percentage points with its 95% interval, drawn on a shared axis
  (blue above zero, red below, gray when the interval includes zero).
* **Verdict** (over the optimization opponents, weighted by importance):
  * ✓ *Improvement confirmed*: the whole interval of the difference is above zero;
  * ! *Not conclusive*: the interval includes zero; the change may help, hurt or do nothing, and
    more validation games would narrow it;
  * ✕ *Worse than the baseline*: the whole interval is below zero.
* **Why these changes were proposed and kept**: the observations that put each change on the list
  (in the form "*card*: drawn in *n* of *m* decisive games; *x*% of drawn copies cast"), its rank, and
  the collection copies it uses. These are statements about recorded games, not explanations of
  why a card is better.
* **Rounds**: every candidate with its win rate per opponent, the stage it reached, why it was
  proposed, the substitutions the constraints ruled out, and Forge's rejections. Each stage links
  to its games (an ordinary experiment page, with card statistics and replays).

**Save as a new version of …** (after validation) stores the final deck as a new immutable version
of the optimized deck, with a note naming the run, the changes and the validation result. If the
deck gained a newer version in the meantime, the new version is still built from the optimized
version plus the changes (the page warns you).

Cancel stops the current stage; recorded games are kept and **Resume** continues where the run
stopped (also after quitting the app).

## Statistics

* Win rates use decisive games only; draws, turn limits, timeouts and engine errors are excluded
  and never count as losses.
* Per-opponent differences use Newcombe's hybrid score interval (from the two Wilson intervals).
  The weighted difference over several opponents combines Agresti–Caffo adjusted proportions,
  which stays honest at 0% or 100% in small samples. With one opponent the two coincide.
* Ranking within the search uses point estimates (standard successive halving). Selection inflates
  the winner's apparent advantage, which is why only the validation games decide the verdict.
* Seeds: each phase (baseline, every stage, validation) has its own seed range; within a stage all
  decks share seeds (common random numbers). The analysis still treats the decks' games as
  independent: identical seeds do not make games comparable once the decks differ (spec 13.5).

## What it does not do

* It makes one change per round (one copy, or several copies of one card for as many of another);
  it does not change several different cards in one round, tune the sideboard for its own sake
  (cards only move there when swapped out), or invent card choices from text.
* Role tags, colors and mana sources only filter and order candidates; they never decide whether a
  deck is legal (Forge does) or good (games do).
* Results describe Forge's AI playing both decks. A change that suits the AI may not suit you.
