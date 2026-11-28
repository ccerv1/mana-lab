# Forge AI benchmarks (spec 14.4)

Mana Lab uses Forge's AI unchanged. These benchmarks record what that AI does in small tactical
positions, so simulation results can be read with its strengths and blind spots in mind. They are
**not** rules tests: a rules-correct game can still contain strategically poor AI play, and a
benchmark the AI misses never fails the build. Rules correctness is covered by the card scenarios
(`packages/engine-client/test/scenarios.integration.test.ts`).

`packages/engine-client/test/ai-benchmarks.integration.test.ts` sets each position up with
Forge's game-state format, lets the AI (seat 1) act while the other seat only passes, and writes
`test-results/ai-benchmarks.json`. It fails only on engine or protocol errors.

## Latest recorded run

Forge `forge-2.0.16` (`583714b8bf`), recorded 2026-11-27 on the reference container.

| Benchmark | Position | AI behaviour | Result |
|---|---|---|---|
| Counter a lethal Fireball | AI at 5 life with Counterspell and two Islands; the opponent casts Fireball for 5 | Countered it | ✓ found |
| Counter a lethal Lightning Bolt | AI at 3 life with Counterspell and two Islands; the opponent casts Lightning Bolt at it | Let it resolve and lost | ✕ missed |
| Kill Savannah Lions with Prodigal Sorcerer | AI has an untapped Prodigal Sorcerer; the opponent has Savannah Lions | Pinged the Lions within one turn cycle | ✓ found |
| Unsummon an enchanted creature | AI holds Unsummon; the opponent's Grizzly Bears wear Holy Strength | Bounced the Bears; Holy Strength went to the graveyard | ✓ found |
| Avoid an unfavourable attack | AI's Grizzly Bears against an untapped Serra Angel | Held the Bears back | ✓ found |
| Control Magic on the real threat | AI holds Control Magic; the opponent has Serra Angel and Llanowar Elves | Took Serra Angel | ✓ found |
| Mirror Universe when behind | AI at 3 life, opponent at 20, AI's upkeep, Mirror Universe untapped | Did not activate it | ✕ missed |
| Howling Mine with Icy Manipulator | AI has Howling Mine and Icy Manipulator; the opponent's turn begins | Did not tap the Mine on the opponent's upkeep (the opponent drew two) | ✕ missed |
| No self-inflicted loss | AI at 2 life; Psychic Venom on one of its two Islands; Unsummon in hand | Did not tap the enchanted Island | ✓ found |

6 of 9 found. What the misses mean for simulations of the owner's decks:

* Forge's AI counters some lethal spells (a big Fireball) but not others (a Lightning Bolt) with
  the same Counterspell up, so countermagic in both decks may be under-used by the AI.
* **Dark Dreams** plays both Mirror Universe and Howling Mine with Icy Manipulator. In AI-versus-AI
  games these cards are likely to be undervalued: the AI does not use Mirror Universe to escape low
  life, and lets its opponent draw from Howling Mine.

## Cards Forge marks as poorly played by its AI

Forge's card scripts flag some cards `AI:RemoveDeck:All`: its AI cannot play them well. The deck
page lists them and the experiment's card table marks them. In the owner's decks: **Twiddle**,
**Recall**, **Mana Short** and **Lim-Dûl's Vault**. Their card statistics in simulations say more
about the AI than about the cards.
