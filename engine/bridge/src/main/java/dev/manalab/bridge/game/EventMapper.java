package dev.manalab.bridge.game;

import java.util.Map;

import com.google.common.collect.Multimap;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import dev.manalab.bridge.game.StateProjector.Perspective;
import forge.game.GameEntityView;
import forge.game.GameView;
import forge.game.card.CardView;
import forge.game.event.GameEvent;
import forge.game.event.GameEventAttackersDeclared;
import forge.game.event.GameEventBlockersDeclared;
import forge.game.event.GameEventCardAttachment;
import forge.game.event.GameEventCardChangeZone;
import forge.game.event.GameEventCardCounters;
import forge.game.event.GameEventCardDamaged;
import forge.game.event.GameEventCardSacrificed;
import forge.game.event.GameEventCardTapped;
import forge.game.event.GameEventGameOutcome;
import forge.game.event.GameEventGameStarted;
import forge.game.event.GameEventLandPlayed;
import forge.game.event.GameEventMulligan;
import forge.game.event.GameEventPlayerDamaged;
import forge.game.event.GameEventPlayerLivesChanged;
import forge.game.event.GameEventShuffle;
import forge.game.event.GameEventSpellAbilityCast;
import forge.game.event.GameEventSpellResolved;
import forge.game.event.GameEventTurnBegan;
import forge.game.event.GameEventTurnPhase;
import forge.game.phase.PhaseType;
import forge.game.zone.ZoneType;

/**
 * Normalizes Forge's game events into Mana Lab's event schema (spec 12.1).
 *
 * <p>Only what Forge reports is emitted. Card names are included only when the card is visible
 * from the session's perspective at the moment of the event, so the event stream cannot leak
 * hidden information (an opponent's draw is reported without the card's identity).</p>
 */
public final class EventMapper {
    private EventMapper() {}

    /** Returns the normalized event, or null for events Mana Lab does not track. */
    public static JsonObject map(final GameEvent ev, final GameView gv, final Perspective who) {
        final JsonObject payload = new JsonObject();
        String type;
        String playerId = null;
        String sourceId = null;
        final JsonArray targets = new JsonArray();

        if (ev instanceof GameEventGameStarted e) {
            type = "game_started";
            playerId = StateProjector.playerId(e.firstTurn());
        } else if (ev instanceof GameEventTurnBegan e) {
            type = "turn_started";
            playerId = StateProjector.playerId(e.turnOwner());
            payload.addProperty("turn", e.turnNumber());
        } else if (ev instanceof GameEventTurnPhase e) {
            type = "phase_changed";
            playerId = StateProjector.playerId(e.playerTurn());
            payload.addProperty("phase", StateProjector.phaseName(e.phase()));
            payload.addProperty("step", StateProjector.stepName(e.phase()));
        } else if (ev instanceof GameEventCardChangeZone e) {
            final ZoneType from = e.from() == null ? null : e.from().zoneType();
            final ZoneType to = e.to() == null ? null : e.to().zoneType();
            type = from == ZoneType.Library && to == ZoneType.Hand ? "card_drawn"
                    : from == ZoneType.Hand && to == ZoneType.Graveyard ? "card_discarded_or_moved"
                    : "zone_changed";
            sourceId = StateProjector.cardId(e.card());
            playerId = e.card() == null ? null : StateProjector.playerId(e.card().getOwner());
            payload.addProperty("from", StateProjector.zoneName(from));
            payload.addProperty("to", StateProjector.zoneName(to));
            putCardName(payload, e.card(), who);
        } else if (ev instanceof GameEventLandPlayed e) {
            type = "land_played";
            playerId = StateProjector.playerId(e.player());
            sourceId = StateProjector.cardId(e.land());
            putCardName(payload, e.land(), who);
        } else if (ev instanceof GameEventSpellAbilityCast e) {
            final boolean trigger = e.si() != null && e.si().isTrigger();
            final boolean spell = e.sa() != null && e.sa().isSpell();
            type = spell ? "spell_cast" : trigger ? "ability_triggered" : "ability_activated";
            playerId = e.si() == null ? null : StateProjector.playerId(e.si().getActivatingPlayer());
            final CardView host = e.sa() == null ? null : e.sa().getHostCard();
            sourceId = StateProjector.cardId(host);
            putCardName(payload, host, who);
            payload.addProperty("description", e.si() == null ? null : e.si().getText());
            if (e.targetDescription() != null) {
                payload.addProperty("targetDescription", e.targetDescription());
            }
            if (e.si() != null) {
                if (e.si().getTargetCards() != null) {
                    e.si().getTargetCards().forEach(c -> targets.add(StateProjector.cardId(c)));
                }
                if (e.si().getTargetPlayers() != null) {
                    e.si().getTargetPlayers().forEach(p -> targets.add(StateProjector.playerId(p)));
                }
            }
        } else if (ev instanceof GameEventSpellResolved e) {
            type = e.hasFizzled() ? "spell_fizzled" : "spell_resolved";
            final CardView host = e.spell() == null ? null : e.spell().getHostCard();
            sourceId = StateProjector.cardId(host);
            putCardName(payload, host, who);
            payload.addProperty("description", e.stackDescription());
        } else if (ev instanceof GameEventAttackersDeclared e) {
            type = "attackers_declared";
            playerId = StateProjector.playerId(e.player());
            final JsonArray attacks = new JsonArray();
            final Multimap<GameEntityView, CardView> m = e.attackersMap();
            for (final Map.Entry<GameEntityView, CardView> en : m.entries()) {
                final JsonObject a = new JsonObject();
                a.addProperty("attackerId", StateProjector.cardId(en.getValue()));
                a.addProperty("defenderId", StateProjector.entityId(en.getKey()));
                attacks.add(a);
            }
            payload.add("attacks", attacks);
        } else if (ev instanceof GameEventBlockersDeclared e) {
            type = "blockers_declared";
            playerId = StateProjector.playerId(e.defendingPlayer());
            final JsonArray blocks = new JsonArray();
            final JsonArray unblocked = new JsonArray();
            for (final Map.Entry<GameEntityView, Multimap<CardView, CardView>> d : e.blockers().entrySet()) {
                for (final Map.Entry<CardView, CardView> en : d.getValue().entries()) {
                    // Forge lists an unblocked attacker as "blocked by itself".
                    if (en.getKey() != null && en.getValue() != null && en.getKey().getId() == en.getValue().getId()) {
                        unblocked.add(StateProjector.cardId(en.getKey()));
                        continue;
                    }
                    final JsonObject b = new JsonObject();
                    b.addProperty("attackerId", StateProjector.cardId(en.getKey()));
                    b.addProperty("blockerId", StateProjector.cardId(en.getValue()));
                    blocks.add(b);
                }
            }
            payload.add("blocks", blocks);
            payload.add("unblockedAttackerIds", unblocked);
        } else if (ev instanceof GameEventPlayerDamaged e) {
            type = "damage_dealt";
            sourceId = StateProjector.cardId(e.source());
            targets.add(StateProjector.playerId(e.target()));
            payload.addProperty("amount", e.amount());
            payload.addProperty("combat", e.combat());
            putCardName(payload, e.source(), who);
        } else if (ev instanceof GameEventCardDamaged e) {
            type = "damage_dealt";
            sourceId = StateProjector.cardId(e.source());
            targets.add(StateProjector.cardId(e.card()));
            payload.addProperty("amount", e.amount());
            payload.addProperty("damageType", e.type() == null ? null : e.type().name());
            putCardName(payload, e.source(), who);
        } else if (ev instanceof GameEventPlayerLivesChanged e) {
            type = "life_changed";
            playerId = StateProjector.playerId(e.player());
            payload.addProperty("oldLife", e.oldLives());
            payload.addProperty("newLife", e.newLives());
        } else if (ev instanceof GameEventCardTapped e) {
            type = "permanent_tapped";
            sourceId = StateProjector.cardId(e.card());
            payload.addProperty("tapped", e.tapped());
            putCardName(payload, e.card(), who);
        } else if (ev instanceof GameEventMulligan e) {
            type = "mulligan_taken";
            playerId = StateProjector.playerId(e.player());
        } else if (ev instanceof GameEventCardCounters e) {
            type = "counters_changed";
            sourceId = StateProjector.cardId(e.card());
            payload.addProperty("counter", e.type() == null ? null : e.type().getName());
            payload.addProperty("oldValue", e.oldValue());
            payload.addProperty("newValue", e.newValue());
        } else if (ev instanceof GameEventCardAttachment e) {
            type = "attachment_changed";
            sourceId = StateProjector.cardId(e.equipment());
            payload.addProperty("from", StateProjector.entityId(e.oldEntity()));
            payload.addProperty("to", StateProjector.entityId(e.newTarget()));
        } else if (ev instanceof GameEventCardSacrificed e) {
            type = "card_sacrificed";
            sourceId = StateProjector.cardId(e.card());
            putCardName(payload, e.card(), who);
        } else if (ev instanceof GameEventShuffle e) {
            type = "library_shuffled";
            playerId = StateProjector.playerId(e.player());
        } else if (ev instanceof GameEventGameOutcome e) {
            type = "game_completed";
            payload.addProperty("winner", e.winningPlayerName());
            payload.addProperty("lastTurn", e.lastTurnNumber());
            final JsonArray lines = new JsonArray();
            if (e.outcomeStrings() != null) {
                e.outcomeStrings().forEach(lines::add);
            }
            payload.add("summary", lines);
        } else {
            return null;
        }

        final JsonObject o = new JsonObject();
        o.addProperty("type", type);
        o.addProperty("turn", gv.getTurn());
        final PhaseType ph = gv.getPhase();
        o.addProperty("phase", StateProjector.phaseName(ph));
        o.addProperty("step", StateProjector.stepName(ph));
        if (playerId != null) {
            o.addProperty("playerId", playerId);
        }
        if (sourceId != null) {
            o.addProperty("sourceCardInstanceId", sourceId);
        }
        if (!targets.isEmpty()) {
            o.add("targetIds", targets);
        }
        o.add("payload", payload);
        o.addProperty("forgeEvent", ev.getClass().getSimpleName());
        return o;
    }

    private static void putCardName(final JsonObject payload, final CardView c, final Perspective who) {
        if (c != null && StateProjector.isVisible(c, who) && c.getCurrentState() != null) {
            payload.addProperty("cardName", c.getCurrentState().getName());
        }
    }
}
