# Playing games (Phase 3)

Play your decks with Forge as the rules engine. Forge decides everything: what you may do, which
targets are legal, how combat and costs work, what the AI does and who wins. Mana Lab shows what
Forge offers and sends your clicks back to Forge, which accepts or rejects each one.

## Starting a game

**Play** offers three modes:

| Mode | What happens |
|---|---|
| Against Forge AI | You play one deck; Forge's AI plays the other with the chosen AI profile. |
| Two players (hot-seat) | Two people share the computer. Before each decision the table is covered with "Pass to …", so neither player sees the other's hand. |
| Watch AI vs AI | Forge's AI plays both decks. Pause, step, fast-forward and change the delay between actions; optionally show both hands. Spectator controls change pacing only. |

Pick exact deck versions (the latest by default), the AI profile (only profiles that exist in the
pinned Forge build are listed), and who starts (Forge's coin flip by default). An optional
**shuffle seed** gives the same shuffles again (Forge's AI may still play differently). Starting a game
launches a dedicated Forge process, which takes a few seconds; it stops when the game ends.

A game keeps running if you visit other screens; **Play** shows a "Live" marker meanwhile.

## The battlefield

* **Top**: the opponent: life, hand size (cards shown face down), library, graveyard and exile
  (click to open), floating mana; then their permanents and lands.
* **Middle**: turn number, whose turn it is, and the current step.
* **Bottom**: your permanents and lands, your life and zones, and your hand.
* **Right**: the open decision, the stack, a card inspector and the game log.

Cards show name, cost, type, power/toughness, counters, marked damage, summoning sickness,
attacking/blocking, and "↷ tapped" (tapped cards are also turned slightly). Auras and Equipment
are listed under the permanent they are attached to. Point at any card to inspect its rules text
(and image, when downloads are enabled).

## Making decisions

When Forge needs you, the right panel shows Forge's own prompt text and buttons, and everything
Forge will accept a click on is outlined on the table **and** listed under the prompt:

* **Priority**: play a land or cast/activate by clicking a highlighted card (Forge's label, such as
  "cast spell: Unsummon", appears on hover and in the list), or press **OK** to pass. **End Turn**
  passes until the end of the turn (Forge still stops when you must decide something).
  A highlighted card in your hand can also be dragged onto your side of the table; dropping it
  sends exactly what clicking it sends, and Forge then asks for costs, modes or targets as usual.
  Dragging is only offered for priority decisions (never, say, for choosing a card to discard).
* **Costs**: **Auto** lets Forge pay; or click lands/mana sources yourself.
* **Targets**: click a highlighted card, player or stack item.
* **Attackers / blockers**: click creatures as Forge's prompt explains (for blocks, the attacker
  first, then your blocker), then **OK**. Forge rejects illegal choices and says why.
* **Questions** (choose cards, order triggers, choose X, yes/no, divide damage) appear as a small
  form in the panel. X costs accept any number; Forge then checks whether you can pay.

* **Combat damage** (several blockers, or trample): the panel lists the blockers in Forge's damage
  order with the lethal damage Forge computed for each (1 with deathtouch) and, with trample, the
  defending player. Enter the split and press **Assign**; Forge rejects a split that skips a
  blocker's lethal damage and says why. **Forge's recommendation** assigns for you.

If Forge ever asks something this version cannot display, the panel says so in red, names the
question, answers nothing for you, and offers to concede or abandon.

### Keyboard

| Key | Action |
|---|---|
| Space | Pass priority (Forge's OK at priority) |
| Enter | Confirm (OK, or the open question's confirm button) |
| Escape | Cancel, when Forge allows it (never "End Turn") |
| Tab | Move between the offered choices and buttons |
| L | Show or hide the game log |
| G | Open your graveyard |
| S | Jump to the stack |
| F | Full screen |

Shortcuts send exactly what the buttons send; Forge validates them the same way.

### Priority stops

**Priority stops…** chooses the steps in which Forge gives you priority, separately for your turn
and the opponent's turn (Forge's desktop defaults: your main phases and blockers step; the
opponent's beginning of combat, attackers, blockers and end step).

## Ending a game

* The game ends when Forge declares a result. The panel shows the winner, the loser's reason
  (for example "life reached 0") and the number of turns.
* **Concede** records a loss for you (Forge's concession).
* **Abandon** stops the game without a result; it stays in the history as "Abandoned" and never
  counts as a loss.
* If the Forge process stops unexpectedly, the game is marked as an engine error, not a loss.

**Recent games** on the Play screen lists every game with its decks, result and length; click one
to replay it.

## Replays

A replay shows the board at every recorded step (each time the turn or step changed), as the
recorded player saw it: in a game against the AI, the AI's hand stays hidden in the replay too.
Step with ◀ ▶ (or the arrow keys), play or pause (Space), drag the position bar, jump to a turn, or
click any log line to jump there.

**Why it ended this way** summarizes the game from its event log only: the winner and the loser's
reason (for example "life reached 0"), who played first, life totals over the game, the biggest
life swings with the cards that dealt the damage, damage taken by source, and spells cast, lands
played, cards drawn and mulligans per player. It never guesses the AI's reasoning. **Export log…**
saves a readable text log.

Simulated games can be replayed too (see the laboratory guide); they show both hands.

## What is recorded

Each game stores the exact deck versions, the Forge commit, the seed Forge used (for reference
only: replays are not guaranteed to be identical), the outcome as Forge reported it, final life
totals and mulligans, and the full event log as received for your perspective. The log never
contains the opponent's hidden cards: the bridge filters every state and event with Forge's own
visibility rules before it leaves the engine process, and Forge's "AI can't play these cards well"
notice (which names cards in the AI's library) is switched off for interactive games.
