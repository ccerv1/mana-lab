package dev.manalab.bridge.game;

import java.util.ConcurrentModificationException;
import java.util.List;

import com.google.common.collect.Multiset;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import forge.card.mana.ManaAtom;
import forge.game.GameEntityView;
import forge.game.GameView;
import forge.game.card.CardView;
import forge.game.card.CardView.CardStateView;
import forge.game.card.CounterType;
import forge.game.combat.CombatView;
import forge.game.phase.PhaseType;
import forge.game.player.PlayerView;
import forge.game.spellability.StackItemView;
import forge.game.zone.ZoneType;

/**
 * Projects Forge's {@link GameView} into Mana Lab's stable, JSON game-state shape (spec 6.1).
 *
 * <p>Hidden information is filtered here, using Forge's own visibility rules
 * ({@link CardView#canBeShownTo(PlayerView)}). A player perspective sees exactly what Forge would
 * show that player; a spectator sees public zones, or everything when hands are revealed.</p>
 */
public final class StateProjector {

    /** Who is looking. {@code viewer == null} means spectator. */
    public record Perspective(PlayerView viewer, boolean revealAll) {
        public static Perspective spectator(final boolean revealAll) {
            return new Perspective(null, revealAll);
        }

        public static Perspective of(final PlayerView viewer) {
            return new Perspective(viewer, false);
        }
    }

    private static final String[] MANA_KEYS = {"W", "U", "B", "R", "G", "C"};
    private static final byte[] MANA_BYTES = {ManaAtom.WHITE, ManaAtom.BLUE, ManaAtom.BLACK, ManaAtom.RED, ManaAtom.GREEN, ManaAtom.COLORLESS};

    private StateProjector() {}

    public static String playerId(final PlayerView p) {
        return p == null ? null : "p" + p.getId();
    }

    public static String cardId(final CardView c) {
        return c == null ? null : "c" + c.getId();
    }

    public static String entityId(final GameEntityView e) {
        if (e instanceof PlayerView p) {
            return playerId(p);
        }
        if (e instanceof CardView c) {
            return cardId(c);
        }
        return null;
    }

    public static boolean isVisible(final CardView c, final Perspective who) {
        if (c == null) {
            return false;
        }
        if (who.revealAll()) {
            return true;
        }
        if (who.viewer() != null) {
            return c.canBeShownTo(who.viewer());
        }
        // spectator without revealed hands: public zones only
        final ZoneType z = c.getZone();
        if (c.isFaceDown()) {
            return false;
        }
        return z == null || z == ZoneType.Battlefield || z == ZoneType.Graveyard || z == ZoneType.Exile
                || z == ZoneType.Stack || z == ZoneType.Command;
    }

    /**
     * Projects the game. Forge mutates its views on the game thread; callers should project while
     * the game thread is parked (awaiting a decision) or from the game thread itself. A
     * concurrent modification is retried a few times as a safety net.
     */
    public static JsonObject project(final GameView gv, final String gameId, final long revision,
                                     final String status, final Perspective who) {
        ConcurrentModificationException last = null;
        for (int attempt = 0; attempt < 5; attempt++) {
            try {
                return projectOnce(gv, gameId, revision, status, who);
            } catch (final ConcurrentModificationException | NullPointerException e) {
                last = e instanceof ConcurrentModificationException cme ? cme : new ConcurrentModificationException(e);
                Thread.onSpinWait();
            }
        }
        throw last;
    }

    private static JsonObject projectOnce(final GameView gv, final String gameId, final long revision,
                                          final String status, final Perspective who) {
        final JsonObject s = new JsonObject();
        s.addProperty("gameId", gameId);
        s.addProperty("revision", revision);
        s.addProperty("turn", gv.getTurn());
        s.addProperty("activePlayerId", playerId(gv.getPlayerTurn()));
        String priority = null;
        for (final PlayerView p : gv.getPlayers()) {
            if (p.getHasPriority()) {
                priority = playerId(p);
            }
        }
        s.addProperty("priorityPlayerId", priority);
        final PhaseType ph = gv.getPhase();
        s.addProperty("phase", phaseName(ph));
        s.addProperty("step", stepName(ph));
        s.addProperty("forgePhase", ph == null ? null : ph.name());
        s.addProperty("status", status);
        s.addProperty("perspective", who.viewer() != null ? playerId(who.viewer()) : (who.revealAll() ? "spectator_revealed" : "spectator"));

        final CombatView combat = gv.getCombat();
        final JsonArray players = new JsonArray();
        for (final PlayerView p : gv.getPlayers()) {
            players.add(projectPlayer(p, combat, who));
        }
        s.add("players", players);

        final JsonArray stack = new JsonArray();
        for (final StackItemView si : gv.getStack().threadSafeIterable()) {
            stack.add(projectStackItem(si, who));
        }
        s.add("stack", stack);

        if (combat != null && combat.getNumAttackers() > 0) {
            final JsonArray atk = new JsonArray();
            for (final CardView a : combat.getAttackers()) {
                final JsonObject o = new JsonObject();
                o.addProperty("attackerId", cardId(a));
                o.addProperty("defenderId", entityId(combat.getDefender(a)));
                final JsonArray bl = new JsonArray();
                final java.util.Collection<CardView> blockers = combat.getBlockers(a);
                if (blockers != null) {
                    for (final CardView b : List.copyOf(blockers)) {
                        bl.add(cardId(b));
                    }
                }
                o.add("blockerIds", bl);
                atk.add(o);
            }
            s.add("combat", atk);
        }
        return s;
    }

    private static JsonObject projectPlayer(final PlayerView p, final CombatView combat, final Perspective who) {
        final JsonObject o = new JsonObject();
        o.addProperty("id", playerId(p));
        o.addProperty("name", p.getName());
        o.addProperty("life", p.getLife());
        o.addProperty("poison", p.getCounters(CounterType.getType("POISON")));
        o.addProperty("handSize", p.getZoneSize(ZoneType.Hand));
        o.addProperty("librarySize", p.getZoneSize(ZoneType.Library));
        final JsonObject pool = new JsonObject();
        for (int i = 0; i < MANA_KEYS.length; i++) {
            final int n = p.getMana(MANA_BYTES[i]);
            if (n > 0) {
                pool.addProperty(MANA_KEYS[i], n);
            }
        }
        o.add("manaPool", pool);
        o.add("battlefield", projectZone(p.getCards(ZoneType.Battlefield), combat, who, false));
        o.add("graveyard", projectZone(p.getCards(ZoneType.Graveyard), combat, who, false));
        o.add("exile", projectZone(p.getCards(ZoneType.Exile), combat, who, false));
        o.add("command", projectZone(p.getCards(ZoneType.Command), combat, who, false));
        final boolean handVisible = who.revealAll() || (who.viewer() != null && who.viewer().getId() == p.getId());
        if (handVisible) {
            o.add("hand", projectZone(p.getCards(ZoneType.Hand), combat, who, false));
        } else {
            // only individually revealed cards (e.g. a revealed hand), never the hidden ones
            final JsonArray revealed = projectZone(p.getCards(ZoneType.Hand), combat, who, true);
            if (!revealed.isEmpty()) {
                o.add("revealedHand", revealed);
            }
        }
        return o;
    }

    private static JsonArray projectZone(final Iterable<CardView> cards, final CombatView combat, final Perspective who, final boolean visibleOnly) {
        final JsonArray arr = new JsonArray();
        if (cards == null) {
            return arr;
        }
        for (final CardView c : List.copyOf(toCollection(cards))) {
            final boolean visible = isVisible(c, who);
            if (visibleOnly && !visible) {
                continue;
            }
            arr.add(projectCard(c, combat, visible));
        }
        return arr;
    }

    private static java.util.Collection<CardView> toCollection(final Iterable<CardView> it) {
        if (it instanceof java.util.Collection<CardView> col) {
            return col;
        }
        final java.util.ArrayList<CardView> out = new java.util.ArrayList<>();
        it.forEach(out::add);
        return out;
    }

    public static JsonObject projectCard(final CardView c, final CombatView combat, final boolean visible) {
        final JsonObject o = new JsonObject();
        o.addProperty("instanceId", cardId(c));
        o.addProperty("ownerId", playerId(c.getOwner()));
        o.addProperty("controllerId", playerId(c.getController()));
        o.addProperty("zone", zoneName(c.getZone()));
        o.addProperty("faceDown", c.isFaceDown());
        o.addProperty("tapped", c.isTapped());
        o.addProperty("token", c.isToken());
        o.addProperty("visible", visible);
        if (visible) {
            final CardStateView st = c.getCurrentState();
            o.addProperty("name", st.getName());
            o.addProperty("typeLine", st.getType() == null ? null : st.getType().toString());
            // null for cards without a mana cost (lands), as in cards.resolve and cards.catalog
            o.addProperty("manaCost", st.getManaCost() == null || st.getManaCost().isNoCost() ? null : st.getManaCost().toString());
            o.addProperty("oracleText", st.getOracleText());
            o.addProperty("setCode", st.getSetCode());
            if (st.isCreature()) {
                o.addProperty("power", st.getPower());
                o.addProperty("toughness", st.getToughness());
            }
            o.addProperty("markedDamage", c.getDamage());
            o.addProperty("summoningSick", c.isSick());
            final JsonObject counters = new JsonObject();
            final Multiset<CounterType> cs = c.getCounters();
            if (cs != null) {
                for (final Multiset.Entry<CounterType> e : cs.entrySet()) {
                    if (e.getCount() > 0) {
                        counters.addProperty(e.getElement().getName(), e.getCount());
                    }
                }
            }
            o.add("counters", counters);
            if (c.getAttachedTo() != null) {
                o.addProperty("attachedTo", cardId(c.getAttachedTo()));
            } else if (c.getEnchantedPlayer() != null) {
                o.addProperty("attachedTo", playerId(c.getEnchantedPlayer()));
            }
            if (combat != null) {
                if (combat.isAttacking(c)) {
                    o.addProperty("attacking", true);
                    o.addProperty("attackingId", entityId(combat.getDefender(c)));
                }
                if (combat.isBlocking(c)) {
                    final JsonArray blocking = new JsonArray();
                    for (final CardView a : combat.getAttackers()) {
                        if (combat.getBlockers(a) != null && combat.getBlockers(a).contains(c)) {
                            blocking.add(cardId(a));
                        }
                    }
                    o.add("blocking", blocking);
                }
            }
        }
        return o;
    }

    private static JsonObject projectStackItem(final StackItemView si, final Perspective who) {
        final JsonObject o = new JsonObject();
        o.addProperty("id", "s" + si.getId());
        o.addProperty("sourceCardId", cardId(si.getSourceCard()));
        o.addProperty("controllerId", playerId(si.getActivatingPlayer()));
        o.addProperty("description", si.getText());
        o.addProperty("isAbility", si.isAbility());
        o.addProperty("isTrigger", si.isTrigger());
        final JsonArray targets = new JsonArray();
        if (si.getTargetCards() != null) {
            for (final CardView c : si.getTargetCards()) {
                targets.add(cardId(c));
            }
        }
        if (si.getTargetPlayers() != null) {
            for (final PlayerView p : si.getTargetPlayers()) {
                targets.add(playerId(p));
            }
        }
        if (si.getTargetStackItems() != null) {
            for (final StackItemView t : si.getTargetStackItems()) {
                targets.add("s" + t.getId());
            }
        }
        o.add("targets", targets);
        return o;
    }

    public static String zoneName(final ZoneType z) {
        if (z == null) {
            return null;
        }
        return switch (z) {
            case Library -> "library";
            case Hand -> "hand";
            case Battlefield -> "battlefield";
            case Graveyard -> "graveyard";
            case Exile -> "exile";
            case Stack -> "stack";
            case Command -> "command";
            default -> z.name().toLowerCase();
        };
    }

    /** Naming only: groups Forge's step enum into the comprehensive-rules phase names. */
    public static String phaseName(final PhaseType ph) {
        if (ph == null) {
            return null;
        }
        return switch (ph) {
            case UNTAP, UPKEEP, DRAW -> "beginning";
            case MAIN1 -> "precombat_main";
            case COMBAT_BEGIN, COMBAT_DECLARE_ATTACKERS, COMBAT_DECLARE_BLOCKERS, COMBAT_FIRST_STRIKE_DAMAGE,
                 COMBAT_DAMAGE, COMBAT_END -> "combat";
            case MAIN2 -> "postcombat_main";
            case END_OF_TURN, CLEANUP -> "ending";
            default -> ph.name().toLowerCase();
        };
    }

    public static String stepName(final PhaseType ph) {
        if (ph == null) {
            return null;
        }
        return switch (ph) {
            case UNTAP -> "untap";
            case UPKEEP -> "upkeep";
            case DRAW -> "draw";
            case MAIN1, MAIN2 -> "main";
            case COMBAT_BEGIN -> "beginning_of_combat";
            case COMBAT_DECLARE_ATTACKERS -> "declare_attackers";
            case COMBAT_DECLARE_BLOCKERS -> "declare_blockers";
            case COMBAT_FIRST_STRIKE_DAMAGE -> "first_strike_damage";
            case COMBAT_DAMAGE -> "combat_damage";
            case COMBAT_END -> "end_of_combat";
            case END_OF_TURN -> "end";
            case CLEANUP -> "cleanup";
            default -> ph.name().toLowerCase();
        };
    }
}
