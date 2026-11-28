# Collection and deck builder (Phase 2)

Record the cards you physically own, build and edit decks against that collection, and see which
cards your decks compete for. Everything here is descriptive: whether a deck is legal or how a card
behaves in a game is always Forge's verdict.

## The card catalog

On first start (and after an engine update) Mana Lab builds a local catalog from the pinned Forge
engine: every card Forge can play (33,943 in Forge 2.0.16), every printing in Forge's edition files
(98,528) and every set (687). It takes about 15 seconds; a banner shows progress. Search, the
collection and deck analysis then work offline. **Settings → Cards and images** shows the catalog
and can rebuild it. See [ADR 0006](decisions/0006-card-catalog-from-forge.md) for why the catalog
comes from Forge rather than Scryfall.

Card images are the only thing downloaded: from Scryfall, the first time a card is shown, at most
about eight requests per second, then kept on disk (500 MB budget by default, oldest files evicted
first). Turn downloads off in Settings and cached images still show; missing ones show a labelled
placeholder.

## Search

Available in the Collection page (**Browse catalog**) and the deck editor:

* text in card names, or in names, types and rules text (**All text**);
* colors: *within these colors* (a mono-blue search also finds colorless cards), *exactly these*,
  or *any of these*;
* card type, set, ownership (*in my collection*, *owned but not all in decks*, *needed by decks but
  not owned*), and sorting by name, mana value or copies owned.

Click a card to open its panel: rules text, roles, every printing with the copies you own, the
decks that use it, and a form to add copies of a specific printing with condition and location.

## Collection

**Collection → Paste list…** or **Import file…** accepts:

| Format | Example |
|---|---|
| Quantity and name | `4 Counterspell`, `4x Counterspell` |
| Forge style | `1 Sol Ring\|LEA`, `1 Sol Ring\|LEA\|269` |
| Arena / Moxfield style | `1 Sol Ring (LEA) 269` |
| CSV with a header row | columns such as Quantity/Count, Name, Set/Edition, Collector Number, Condition, Location, Notes, Foil (the exports of most collection tools work) |

Lines without a set record the copies as *printing not recorded*; they still count as owned.
Unknown cards, or a set and collector number Forge does not list, are reported line by line and
never guessed (the report shows the collector numbers Forge does list for that set). Optional
location and condition apply to every line of a paste.

**My cards** lists entries with steppers to change quantities; setting 0 removes an entry. Entries
with the same printing, condition and location merge. **Export CSV** writes Quantity, Name, Set,
Set Name, Collector Number, Rarity, Condition, Location and Notes.

* **Where:** chips show every location with its card count; click one to list only that location
  (click again, or **All**, to clear it).
* Tick entries (or the header box for every entry shown) to open the bulk bar: **Move** them to a
  location (an existing one or a new name; empty clears the location), **Set condition**, or
  **Remove** them. Entries that become identical to another entry merge.
* Every removal — the bulk bar, the ✕ of a row, or **−** on the last copy — shows **Undo**, which
  puts the removed entries back exactly as they were (same printing, condition, location, notes
  and dates).

## Allocation conflicts

Mana Lab compares the copies you own (any printing) with the copies the **latest version of each
active deck** uses. Archived decks are ignored.

* **Conflicts** (Collection tab and the stat at the top): cards you own, but fewer copies than your
  decks need together. Example: you own 3 Counterspell; Blue Tempo uses 1, Dark Dreams 4 → short 2.
* Per deck (deck page **Collection** card, editor **Collection** tab): *Owned*, *Missing n* (not
  enough copies even for this deck alone), or *Shared* (enough for this deck, but not for every
  deck that uses the card). Basic lands you never recorded are hidden unless you ask for them.

## Deck editor

Open it from a deck (**Open in editor**) or with **Decks → New deck**.

* Add cards from the search on the left with **+** (main deck) or **SB** (sideboard). Change
  quantities with the steppers, move a line between main deck and sideboard, and pick a printing
  for each line (*Any* lets Forge choose the art). The same card can appear in several printings.
* The header shows the main-deck count against your minimum, house-rule problems and missing cards
  as you edit. The right panel has the live **Analysis**, the **Collection** check of the unsaved
  draft and the **House rules** details.
* **Save new version** creates an immutable version (with your note) and asks Forge to validate it;
  the result appears in the confirmation. Earlier versions, and every experiment that used them,
  never change. Saving an unchanged list creates nothing.
* **Simulate…** is available as soon as there are no unsaved changes: it opens a new experiment with
  this exact version as deck A.
* **Save as new deck…** branches the current list into a separate deck (a variant) without touching
  the original. **Duplicate** on the deck page does the same from a stored version.

**Edit as text** on the deck page is still available for pasting whole lists.

## Analysis

Shown on the deck page and in the editor, computed from catalog metadata (counts only):

| Measure | Definition |
|---|---|
| Lands | cards with the Land type; "make mana" counts lands with a mana ability |
| Lands without a mana ability | e.g. Maze of Ith, Bazaar of Baghdad — counted as lands, not as mana sources |
| Mana rocks / creatures | nonland permanents with a repeatable tap-for-mana ability |
| Rituals | spells that add mana once (Dark Ritual); listed separately, never counted as sources |
| Colors: symbols vs sources | colored mana symbols in nonland costs (hybrid and Phyrexian count half) against copies of lands and of rocks/creatures that can produce each color; "any color" sources count for every color, conditional ones (Fellwar Stone, Reflecting Pool) are listed but not counted |
| Mana curve | nonland main-deck cards by mana value (7+ grouped), creatures and other spells stacked |
| Early plays | nonland cards with mana value ≤ 2 |
| Opening seven | exact hypergeometric probabilities of 0–7 lands, and of at least two mana-producing lands, in the first seven cards (before mulligans) |
| Roles | see below; a card can have several roles |

**Compare…** on the deck page shows the card differences between two versions (of the same deck or
of different decks), side-by-side statistics, both mana curves in the deck A/B colors, and role
counts. Whether a change makes the deck better is a question for the Laboratory.

## Roles

Each card gets role tags (threat, removal, countermagic, card draw, card selection, mana
acceleration, mana denial, discard, finisher, combat trick, board control, combo piece, utility)
from three sources. The first two are combined; your overrides then add or remove tags:

1. **rules** over Forge's parsed abilities — `Counter` → countermagic, `Destroy`/`DealDamage`/
   `GainControl`/bounce → removal, `Draw` → card draw, `Dig`/`Scry`/tutors → card selection, a
   nonland mana ability → mana acceleration, creature power ≥ 5 → finisher, and so on;
2. **curated tags** for the cards in the bundled decks (e.g. Psychic Venom as mana denial, Underworld
   Dreams and Wheel of Fortune as combo pieces);
3. **your overrides** — click a role in the card panel to set or clear it; right-click returns it to
   the automatic value (overridden roles are underlined).

No language model is involved; the tags are labels for analysis and future optimization constraints.

## House rules

**Settings → House rules** sets the construction rules the editor checks on top of Forge's own
Constructed validation: minimum and maximum main-deck size, maximum sideboard, copies per card,
banned and restricted (one copy) lists, and an optional list of allowed sets (**Old School sets**
fills in LEA, LEB, 2ED, ARN, ATQ, LEG, DRK and FEM). Basic lands and cards that allow any number of
copies are exempt from the copy limit, per Forge's card data. A card passes the set rule if Forge
lists a printing of it in one of the allowed sets.
