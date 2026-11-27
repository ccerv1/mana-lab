# Using the Laboratory

Mana Lab's first release is a simulation laboratory: import decks, pit two exact versions against
each other for hundreds or thousands of Forge AI-versus-AI games, and read the results.

## Running the app

From a development checkout (after `pnpm install` and `pnpm bootstrap`):

```bash
pnpm dev
```

Or build an app for your OS and launch it like any other program (no terminal needed afterwards):

```bash
pnpm package
```

The result is in `apps/desktop/release/` (AppImage/tar.gz on Linux, dmg/zip on macOS, installer/zip
on Windows; builds are unsigned for now). Java 17+ must be installed until the bundled runtime lands
(Phase 6); if `java` is not on the PATH, set its location under **Settings → Engine**.

User data lives in the platform's application-data folder (shown under **Settings → Data**):
`database/mana-lab.sqlite`, `logs/engine-*.log` (one per engine process), and `forge-home/` (Forge's
private profile directories). Updating the app never touches it.

## Decks

* **Import files…** accepts Forge `.dck` files and plain lists (`4 Counterspell`, one card per line;
  a line `Sideboard` starts the sideboard). **Paste a list…** does the same from the clipboard.
  **Import example decks** loads the bundled Blue Tempo, Dark Dreams, Azorius Control and Green Aggro.
* Every import and every edit is checked by **Forge** (`Forge-valid` / `Problems`). Forge decides
  whether a card exists and is implemented and whether the deck meets Constructed rules (60 cards
  minimum, four copies). Card types and mana costs on the deck page come from Forge too.
* **Open in editor** edits the deck card by card with live analysis (see
  [collection.md](collection.md#deck-editor)); **Edit as text** opens it as Forge text. Saving
  creates a **new version** with an optional note; earlier versions — and every result recorded
  with them — never change. Identical content does not create a version.
* **Duplicate** branches a version into a new deck (e.g. "Dark Dreams — no Howling Mine").
* **Export .dck** writes the exact version Forge plays.

## Experiments

**Laboratory → New experiment**:

| Setting | Meaning |
|---|---|
| Experiment type | *Head to head* (two versions), *Round robin* (every pair among three or more decks) or *Variant comparison* (each variant against each opponent). |
| Deck A / Deck B, version | The exact versions that will play (head to head). Deck A always sits in seat 0. |
| Games | Per matchup: 100 / 500 / 1,000 / 5,000 or any number up to 100,000. The form shows the total. |
| Starting player | *Alternating* (default) puts each deck on the play in exactly half the games. *Random* flips a (seeded) coin. |
| Parallel workers | Forge processes running at once. Each uses about the configured heap plus ~300 MB. |
| Random seed | Blank picks one. It is always recorded; game *i* uses seed + *i*. |
| Turn limit | Games reaching it end as **turn limit** — reported separately, never as a draw or a result. |
| Time limit per game | Exceeding it records a **timeout** — never a loss. |
| AI profiles | Profiles that exist in the pinned Forge build (Default, Cautious, Reckless, Experimental, …). |

While it runs you see games recorded, games per minute, an ETA and the live results. **Cancel**
stops the workers; recorded games are kept and **Resume** plays only the missing ones (the same
game index always gets the same seed and starting seat). Closing the app interrupts a run the same
way; it shows as *Interrupted* and can be resumed.

## Experiment templates

**Laboratory → Experiment templates** holds the bundled questions (spec 16.1):

| Template | Question |
|---|---|
| Blue Tempo: 22 vs. 23 Islands | Does the additional land improve performance? |
| Blue Tempo: Psychic Venom count | Are four copies better than two? |
| Blue Tempo: Power Sink count | How valuable is mana denial? |
| Dark Dreams: Howling Mine | Does symmetrical card draw help or hurt? |
| Dark Dreams: Dark Ritual | Does acceleration outweigh late-game dead draws? |
| Dark Dreams: Hymn to Tourach | How valuable is early hand disruption? |
| Four-deck round robin | Which deck is strongest across matchups? |
| Collection optimization | What improvements are possible without acquiring cards? (opens Optimize) |

A variant template shows the exact change (e.g. "+1 Island, −1 Phantasmal Terrain") before it runs.
The copies that keep the deck at its size go to (or come from) a card you pick; the suggested one is
only a default. The variant is saved as its own deck ("Blue Tempo — 23 Islands", a new version if
it already exists), Forge validates it, and both versions then play every opponent you choose.

## Reading the results

* **Win rate** = wins ÷ decisive games, with a **95% Wilson confidence interval**. With 100 games
  the interval is roughly ±10 points; with 1,000, about ±3.
* **Outcomes** lists draws, turn limits, timeouts and engine errors separately. They are excluded
  from win rates and never counted as losses.
* **On the play / on the draw** splits deck A's win rate by who took the first turn.
* **Game length** shows decisive games by final turn, stacked by winner (Forge counts both players'
  turns: turn 20 is about ten turns each).
* **Card performance** per deck: how often a card was drawn, in the opening hand, cast (or played,
  for lands), copies used per copy drawn, the share of casts that resolved (countered or fizzled
  spells did not), the average turn it was cast, damage it dealt to the opponent and to the
  opponent's creatures per game drawn, copies left in hand at the end, and win rate when drawn vs
  not drawn. Damage is attributed conservatively: only while you controlled the card and only
  against the opponent. These are **correlations**, not causal effects — see
  `simulation-methodology.md`. A "per copy drawn" of 0.00 is highlighted: Forge's AI drew the card
  but never cast it, which usually says more about the AI than about the card. Experiments recorded
  before these metrics existed show "—" for them. Cards Forge marks as ones its AI cannot play well
  carry an **AI-limited** badge (see `ai-benchmarks.md`).
* **Games** is the per-game log (seed, who was on the play, outcome, turns, final life,
  mulligans), filterable by outcome.
* **Reproducibility** lists the deck versions, Forge version and commit, seed, limits and AI
  profiles behind the numbers.

With more than one matchup, a **matchup matrix** comes first: each cell is the row deck's win rate
against the column deck (blue above 50%, red below, gray near even), with its 95% interval; the
standings beside it total each deck's decisive games across all its matchups. Each matchup keeps
its own section below with the usual detail.

**Re-run with the same seeds** creates a copy of the experiment (same deck versions, seeds, seats,
limits and AI profiles) and runs it. The copy's page then shows a **reproduction check**: how many
games ended the same way, with the same winner, and identically (same turn count and life totals),
game by game. Seeded Forge games repeated exactly in our measurements, but Forge's AI also works
within time budgets, so a slower or busier machine can make individual games diverge. Win rates
and their intervals are what must agree.

**Export CSV** writes one row per recorded game. **Export JSON** writes a self-contained file: the
experiment configuration, the exact `.dck` text of both versions, the Forge commit(s), the summaries
and every game result.

## Settings

Default workers (half the CPU threads, at most four), memory per worker (1,536 MB), games per batch
(50), default time and turn limits, default number of games, and the Java executable.

## Replaying simulated games

**Replays** in the experiment form chooses which games keep a full log: every tenth game (the
default), every game, or none. A full log (every engine event and the board at each step) takes
about 0.1 MB per game. In the experiment's game log, games with a log have a **Replay** link: the
replay shows both hands, the life totals over the game, the biggest swings and their sources, and
the per-player counts, all from the engine's events. The per-card statistics of the experiment
are counted from the same events; an integration test checks that they reconcile game by game.
