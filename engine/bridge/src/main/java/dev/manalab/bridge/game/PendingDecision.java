package dev.manalab.bridge.game;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

import com.google.gson.JsonObject;

import forge.gamemodes.match.input.Input;

/**
 * A decision the bridge has published and is waiting on.
 *
 * <p>Two shapes exist because Forge asks for input in two ways:</p>
 * <ul>
 *   <li>{@link Type#INPUT}: an interactive prompt (priority, attackers, targets, mana payment).
 *       The game thread is parked on the input's latch; the response is replayed into Forge as the
 *       equivalent clicks on the Forge event thread, and Forge validates them.</li>
 *   <li>{@link Type#DIALOG}: a blocking question ({@code getChoices}, {@code confirm}, ...). The
 *       asking thread waits on {@link #future} for the validated answer.</li>
 * </ul>
 */
final class PendingDecision {
    enum Type { INPUT, DIALOG }

    final String decisionId;
    final String playerId;
    /** The revision of the state sent immediately before this decision (set on publish). */
    volatile long stateRevision;
    final String kind;
    final Type type;
    final BridgeGuiGame gui;
    final Input input; // INPUT only
    final CompletableFuture<JsonObject> future; // DIALOG only
    /** optionId -> Forge object it stands for. */
    final Map<String, Object> options = new LinkedHashMap<>();
    int minSelections;
    int maxSelections;
    Integer minValue;
    Integer maxValue;
    boolean cancellable;
    boolean acceptsAnyVisibleCard;
    /** For "divide an amount" questions: the total Forge asked for, or null. */
    Integer assignAmount;
    boolean assignAtLeastOne;
    /**
     * Combat damage: the assignable targets in Forge's damage order, Forge's lethal amount for each,
     * whether the order binds (as in Forge's own assignment dialog), and options that may be chosen
     * instead of an assignment ("auto", "skip").
     */
    java.util.List<String> assignTargets;
    Map<String, Integer> assignLethal;
    boolean assignOrdered;
    boolean assignDefenderNeedsLethal;
    java.util.Set<String> assignChoiceIds = java.util.Set.of();
    JsonObject request;
    /** Prompt content as published (INPUT only), to republish when Forge redraws it differently. */
    String signature;

    PendingDecision(final String decisionId, final String playerId, final long stateRevision, final String kind,
                    final Type type, final BridgeGuiGame gui, final Input input) {
        this.decisionId = decisionId;
        this.playerId = playerId;
        this.stateRevision = stateRevision;
        this.kind = kind;
        this.type = type;
        this.gui = gui;
        this.input = input;
        this.future = type == Type.DIALOG ? new CompletableFuture<>() : null;
    }
}
