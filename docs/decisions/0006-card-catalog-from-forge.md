# ADR 0006: Build the card catalog from Forge; use Scryfall only for images

Date: 2026-11-27 · Status: accepted

## Context

Phase 2 needs a searchable card catalog: names, rules text, types, colors, mana costs, printings
(set and collector number), rarity, and enough mana information to analyze decks. The spec
(sections 8.1 and 8.3) suggested Scryfall bulk data for descriptive metadata and printings, plus a
Forge-name ↔ Scryfall mapping with a report of cards that cannot be resolved.

That approach has three costs:

1. **Two card databases that can disagree.** Every card used in a deck must exist in Forge anyway
   (Forge is the rules authority). A Scryfall catalog would list cards Forge cannot play and spell
   some names differently (split cards, Alchemy rebalanced cards, alternate names, accents), so a
   mapping layer and an "unresolved cards" report would be permanent fixtures.
2. **A large network download** (hundreds of megabytes of bulk JSON for every printing) on first start, plus
   refreshes. Spec 4 asks for local-first operation with network use limited to optional metadata
   and artwork.
3. **Mana analysis** (which lands make mana, rocks, rituals) would have to be inferred from Oracle
   text in TypeScript, which is close to interpreting rules.

Forge already ships everything except images: ~34,000 card scripts with Oracle text, types, costs,
colors and abilities, and edition files with set codes, release dates, collector numbers, rarities
and artists for ~98,000 printings across ~690 sets (Forge 2.0.16: 33,943 cards, 98,528 printings, 687 sets).

## Decision

* The bridge exports Forge's card database through two read-only methods, `cards.catalog`
  (paged; needs an engine started with `lazyCardScripts: false`) and `cards.sets`.
* The desktop app imports them into SQLite on first start and whenever the pinned Forge commit
  changes (about 15 s). Search uses SQLite FTS5; collection, allocation and deck analysis read only
  this local copy.
* Mana information comes from Forge's parsed abilities: `AB$ Mana` with a tap cost marks a
  repeatable source, `SP$ Mana` marks a ritual, `ManaReflected` (Fellwar Stone) marks a
  conditional any-color source. Lands without a mana ability (Maze of Ith, Bazaar of Baghdad) are
  reported as such.
* Copy-limit exceptions ("any number of cards named …", basic lands) come from Forge's
  `DeckFormat` data.
* Role tags (removal, countermagic, …) are derived from Forge's ability API names
  (`Counter`, `Destroy`, `ChangeZone:Battlefield>Hand`, …), plus a curated list and user overrides.
  They are descriptive labels, not rules.
* Scryfall is used only for card images, downloaded on first view (rate-limited, with a
  descriptive User-Agent) and cached locally with a size budget. The user can switch downloads off.
  Forge set codes are translated to Scryfall codes using the `ScryfallCode` field of Forge's
  edition files.

## Consequences

* One source of truth: every card in the catalog is one Forge can play, with Forge's spelling, and
  deck validation and search agree by construction.
* No bulk download; the app works fully offline (images degrade to a labelled placeholder).
* Prices, Oracle IDs, rulings and multilingual names are not available. If needed later they can be
  added from Scryfall as optional enrichment keyed by set code + collector number.
* Forge's edition data occasionally numbers old printings differently from other tools; collection
  imports that name a set and collector number Forge does not list are reported (with the numbers
  Forge does list), never guessed.
* A change to the catalog export format must be accompanied by a catalog rebuild; today a rebuild
  happens automatically only when the Forge commit changes, or on demand from Settings.
