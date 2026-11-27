package dev.manalab.bridge.game;

import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import forge.LobbyPlayer;
import forge.ai.ComputerUtilCombat;
import forge.deck.CardPool;
import forge.game.Game;
import forge.game.GameEntity;
import forge.game.GameEntityView;
import forge.game.card.Card;
import forge.game.card.CardCollection;
import forge.game.card.CardView;
import forge.game.combat.CombatView;
import forge.game.phase.PhaseType;
import forge.game.player.DelayedReveal;
import forge.game.player.IHasIcon;
import forge.game.player.Player;
import forge.game.player.PlayerView;
import forge.game.spellability.SpellAbilityView;
import forge.game.spellability.StackItemView;
import forge.gamemodes.match.AbstractGuiGame;
import forge.gamemodes.match.Selection;
import forge.gamemodes.match.input.Input;
import forge.gamemodes.match.input.InputConfirm;
import forge.gamemodes.match.input.InputLockUI;
import forge.gamemodes.match.input.InputPayMana;
import forge.item.PaperCard;
import forge.localinstance.skin.FSkinProp;
import forge.player.PlayerControllerHuman;
import forge.trackable.TrackableCollection;
import forge.trackable.TrackableObject;
import forge.util.FSerializableFunction;
import forge.util.ITriggerEvent;

/**
 * Forge's per-player GUI, implemented headlessly: every prompt and question Forge raises for a
 * human seat becomes a Mana Lab {@code DecisionRequest}, and every answer is handed back to Forge.
 *
 * <p>This class reports options exactly as Forge offers them (buttons, the cards and players a
 * prompt marks as selectable or actionable, the items of a choice list). It never computes legality
 * itself; Forge re-validates every answer and signals rejections through
 * {@link #flashIncorrectAction()}.</p>
 */
public final class BridgeGuiGame extends AbstractGuiGame {

    private final GameSession session;
    private volatile PlayerControllerHuman controller;
    private volatile PlayerView owner;

    // Latest prompt state Forge pushed for the active input.
    private volatile String promptMessage = "";
    private volatile String button1 = "OK";
    private volatile String button2 = "Cancel";
    private volatile boolean button1Enabled;
    private volatile boolean button2Enabled;
    private volatile boolean rejectedFlag;
    private volatile String lastMessage;

    /** Steps (by whose turn) where this seat wants to receive priority with an empty stack. */
    private final Set<PhaseType> stopsOwnTurn = EnumSet.noneOf(PhaseType.class);
    private final Set<PhaseType> stopsOpponentTurn = EnumSet.noneOf(PhaseType.class);

    BridgeGuiGame(final GameSession session) {
        this.session = session;
        // Forge desktop's default priority stops.
        stopsOwnTurn.addAll(EnumSet.of(PhaseType.MAIN1, PhaseType.COMBAT_DECLARE_BLOCKERS, PhaseType.MAIN2));
        stopsOpponentTurn.addAll(EnumSet.of(PhaseType.COMBAT_BEGIN, PhaseType.COMBAT_DECLARE_ATTACKERS,
                PhaseType.COMBAT_DECLARE_BLOCKERS, PhaseType.END_OF_TURN));
    }

    void bind(final PlayerControllerHuman controller, final PlayerView owner) {
        this.controller = controller;
        this.owner = owner;
    }

    PlayerControllerHuman controller() {
        return controller;
    }

    PlayerView owner() {
        return owner;
    }

    String playerId() {
        return StateProjector.playerId(owner);
    }

    synchronized void setStops(final Collection<PhaseType> ownTurn, final Collection<PhaseType> opponentTurn) {
        stopsOwnTurn.clear();
        stopsOwnTurn.addAll(ownTurn);
        stopsOpponentTurn.clear();
        stopsOpponentTurn.addAll(opponentTurn);
    }

    synchronized JsonObject stopsJson() {
        final JsonObject o = new JsonObject();
        final JsonArray own = new JsonArray();
        stopsOwnTurn.forEach(p -> own.add(p.name()));
        final JsonArray opp = new JsonArray();
        stopsOpponentTurn.forEach(p -> opp.add(p.name()));
        o.add("ownTurn", own);
        o.add("opponentTurn", opp);
        return o;
    }

    boolean consumeRejected() {
        final boolean r = rejectedFlag;
        rejectedFlag = false;
        return r;
    }

    String consumeLastMessage() {
        final String m = lastMessage;
        lastMessage = null;
        return m;
    }

    // ------------------------------------------------------------------ input prompts

    @Override
    public void awaitInput(final CountDownLatch done) throws InterruptedException {
        // The input's showMessageInitial() was queued on forge-edt before the game thread got here,
        // so a task queued now runs after the prompt, buttons and selection are all in place.
        session.edt().execute(() -> publishInputDecision(null));
        done.await();
    }

    /** Publishes the active Forge input as a decision (runs on forge-edt). */
    void publishInputDecision(final String rejectionReason) {
        final PlayerControllerHuman pc = controller;
        if (pc == null || session.isTerminated()) {
            return;
        }
        final Input input = pc.getInputProxy().getInput();
        if (input == null || input instanceof InputLockUI || pc.getInputQueue().getInput() != input) {
            return;
        }
        if (input instanceof InputPayMana pay && pay.isActivatingManaAbility()) {
            return; // payment in progress on the game thread; Forge redraws the prompt when it ends
        }
        final String kind = inputKind(input);
        final DecisionBuilder b = new DecisionBuilder(kind, PendingDecision.Type.INPUT, input);
        b.prompt = promptMessage;
        b.meta.addProperty("forgeInput", inputName(input));
        if (rejectionReason != null) {
            b.meta.addProperty("previousActionRejected", true);
            b.meta.addProperty("rejectionReason", rejectionReason);
        }

        b.option("button:ok", button1, "ok", null, null, !button1Enabled);
        b.option("button:cancel", button2, "cancel", null, null, !button2Enabled);

        final Selection sel = getSelection();
        final Set<String> chosen = new LinkedHashSet<>();
        if (sel != null) {
            for (final CardView c : sel.cards()) {
                b.cardOption(c, describeCardAction(pc, c));
            }
            for (final TrackableObject t : sel.targets()) {
                b.trackableOption(t);
            }
            for (final CardView c : sel.actionable()) {
                b.cardOption(c, describeCardAction(pc, c));
            }
            for (final TrackableObject t : sel.chosen()) {
                final String id = t instanceof PlayerView p ? StateProjector.playerId(p)
                        : t instanceof CardView c ? StateProjector.cardId(c)
                        : t instanceof StackItemView s ? "s" + s.getId() : null;
                if (id != null) {
                    chosen.add(id);
                }
            }
            b.d.minSelections = 0;
            b.d.maxSelections = Integer.MAX_VALUE;
            if (sel.max() > 0) {
                b.meta.addProperty("selectionMin", sel.min());
                b.meta.addProperty("selectionMax", sel.max());
            }
        }

        // Prompt-specific clickables Forge accepts but does not list in the selection.
        final CombatView combat = getGameView() == null ? null : getGameView().getCombat();
        if ("choose_blockers".equals(kind) && combat != null) {
            for (final CardView attacker : combat.getAttackers()) {
                b.cardOption(attacker, "Select attacker " + attacker.getCurrentState().getName());
            }
        }
        if ("choose_attackers".equals(kind) && owner != null) {
            for (final PlayerView opp : owner.getOpponents()) {
                b.option("player:" + StateProjector.playerId(opp), "Attack " + opp.getName(), opp, null,
                        StateProjector.playerId(opp), false);
            }
        }
        if ("pay_cost".equals(kind) && owner != null) {
            final String[] colors = {"W", "U", "B", "R", "G", "C"};
            final byte[] atoms = {forge.card.mana.ManaAtom.WHITE, forge.card.mana.ManaAtom.BLUE, forge.card.mana.ManaAtom.BLACK,
                    forge.card.mana.ManaAtom.RED, forge.card.mana.ManaAtom.GREEN, forge.card.mana.ManaAtom.COLORLESS};
            for (int i = 0; i < colors.length; i++) {
                if (owner.getMana(atoms[i]) > 0) {
                    b.option("mana:" + colors[i], "Use floating " + colors[i] + " mana", atoms[i], null, null, false);
                }
            }
        }
        if ("priority".equals(kind) || "pay_cost".equals(kind)) {
            // Forge accepts a click on any card the player can see and decides what it means.
            b.d.acceptsAnyVisibleCard = true;
            b.meta.addProperty("acceptsAnyVisibleCard", true);
        }
        final JsonArray chosenArr = new JsonArray();
        chosen.forEach(chosenArr::add);
        b.meta.add("chosenIds", chosenArr);
        b.d.cancellable = false;
        // Forge redraws prompts often. Publish again only when what the player sees changed: the
        // same input can first be drawn in a transitional state (e.g. buttons still disabled) and
        // a later redraw must replace that decision, or the client is left unable to answer.
        b.d.signature = b.prompt + '\u0000' + b.opts + '\u0000' + b.meta;
        if (session.hasPendingInputDecision(playerId(), input, b.d.signature)) {
            return;
        }
        session.publish(b.d, b.toRequest());
    }

    /**
     * Forge's desktop shows "Waiting for opponent..." (buttons disabled) from a timer while the
     * opponent acts. Headless, that prompt only races with the real prompt Forge draws next.
     */
    @Override
    public void awaitNextInput() {
        // intentionally empty
    }

    private static String describeCardAction(final PlayerControllerHuman pc, final CardView c) {
        String action = null;
        try {
            action = pc.getActivateDescription(c);
        } catch (final RuntimeException ignored) {
            // describing is cosmetic
        }
        final String name = c.getCurrentState() == null ? "card" : c.getCurrentState().getName();
        return action == null || action.isBlank() ? name : action + ": " + name;
    }

    /**
     * Forge often uses anonymous subclasses (e.g. the cleanup discard is an anonymous
     * InputSelectCardsFromList); their simple name is empty, so use the nearest named class.
     */
    static String inputName(final Input input) {
        Class<?> c = input.getClass();
        while (c.getSimpleName().isEmpty() && c.getSuperclass() != null) {
            c = c.getSuperclass();
        }
        return c.getSimpleName();
    }

    static String inputKind(final Input input) {
        final String n = inputName(input);
        return switch (n) {
            case "InputPassPriority" -> "priority";
            case "InputAttack" -> "choose_attackers";
            case "InputBlock" -> "choose_blockers";
            case "InputSelectTargets", "InputSelectStackItems" -> "choose_targets";
            case "InputPayMana", "InputPayManaOfCostPayment" -> "pay_cost";
            case "InputConfirmMulligan", "InputLondonMulligan" -> "mulligan";
            case "InputConfirm" -> "confirm";
            case "InputSelectCardsFromList", "InputSelectEntitiesFromList", "InputSelectCardsForConvokeOrImprovise" -> "choose_cards";
            default -> n.startsWith("InputPayMana") ? "pay_cost" : "choose_option";
        };
    }

    @Override
    public void showPromptMessage(final PlayerView playerView, final String message, final CardView card) {
        promptMessage = message == null ? "" : message;
        // Forge (re)draws a prompt in one forge-edt task: message, buttons, selection. A task queued
        // now runs after that task, so it sees the finished prompt. This also catches prompts Forge
        // redraws by itself, e.g. after an asynchronous mana payment completes.
        session.edt().execute(() -> publishInputDecision(null));
    }

    @Override
    public void updateButtons(final PlayerView owner, final String label1, final String label2, final boolean enable1,
                              final boolean enable2, final boolean focus1) {
        button1 = label1;
        button2 = label2;
        button1Enabled = enable1;
        button2Enabled = enable2;
    }

    @Override
    public void flashIncorrectAction() {
        rejectedFlag = true;
    }

    @Override
    public void message(final String message, final String title) {
        lastMessage = message;
        session.notifyMessage(playerId(), title, message, "info");
    }

    @Override
    public void showErrorDialog(final String message, final String title) {
        lastMessage = message;
        session.notifyMessage(playerId(), title, message, "error");
    }

    @Override
    public boolean isUiSetToSkipPhase(final PlayerView playerTurn, final PhaseType phase) {
        final boolean ownTurn = owner != null && playerTurn != null && playerTurn.getId() == owner.getId();
        synchronized (this) {
            return !(ownTurn ? stopsOwnTurn : stopsOpponentTurn).contains(phase);
        }
    }

    // ------------------------------------------------------------------ blocking dialogs

    private JsonObject await(final DecisionBuilder b) {
        if (session.isTerminated()) {
            return cancelledResponse();
        }
        session.publish(b.d, b.toRequest());
        try {
            return b.d.future.get();
        } catch (final InterruptedException e) {
            Thread.currentThread().interrupt();
            return cancelledResponse();
        } catch (final ExecutionException e) {
            return cancelledResponse();
        }
    }

    private static JsonObject cancelledResponse() {
        final JsonObject o = new JsonObject();
        o.addProperty("cancelled", true);
        return o;
    }

    private static boolean isCancelled(final JsonObject r) {
        return r.has("cancelled") && r.get("cancelled").getAsBoolean();
    }

    private static List<Object> selectedObjects(final PendingDecision d, final JsonObject r) {
        final List<Object> out = new ArrayList<>();
        if (r.has("selectedOptionIds") && r.get("selectedOptionIds").isJsonArray()) {
            for (final JsonElement e : r.getAsJsonArray("selectedOptionIds")) {
                out.add(d.options.get(e.getAsString()));
            }
        }
        return out;
    }

    @Override
    @SuppressWarnings("unchecked")
    public <T> List<T> getChoices(final String message, final int min, final int max, final List<T> choices,
                                  final List<T> selected, final FSerializableFunction<T, String> display) {
        if (choices == null || choices.isEmpty()) {
            return new ArrayList<>();
        }
        if (min == -1 && max == -1) { // a reveal: nothing to choose
            session.notifyReveal(playerId(), message, labels(choices, display), choices);
            return new ArrayList<>();
        }
        final DecisionBuilder b = new DecisionBuilder(choices.get(0) instanceof CardView ? "choose_cards" : "choose_option",
                PendingDecision.Type.DIALOG, null);
        b.prompt = message;
        addChoiceOptions(b, choices, display);
        b.d.minSelections = Math.max(0, min);
        b.d.maxSelections = max < 0 ? choices.size() : max;
        b.d.cancellable = min == 0;
        if (selected != null && !selected.isEmpty()) {
            final JsonArray pre = new JsonArray();
            for (final T s : selected) {
                final int idx = choices.indexOf(s);
                if (idx >= 0) {
                    pre.add("o" + idx);
                }
            }
            b.meta.add("preselectedIds", pre);
        }
        final JsonObject r = await(b);
        if (isCancelled(r)) {
            return new ArrayList<>();
        }
        final List<T> out = new ArrayList<>();
        for (final Object o : selectedObjects(b.d, r)) {
            out.add((T) o);
        }
        return out;
    }

    @Override
    @SuppressWarnings("unchecked")
    public <T> List<T> many(final String title, final String topCaption, final int min, final int max,
                            final List<T> sourceChoices, final List<T> destChoices, final CardView c) {
        final List<T> pool = new ArrayList<>(sourceChoices);
        if (destChoices != null) {
            pool.addAll(destChoices);
        }
        if (pool.isEmpty()) {
            return new ArrayList<>();
        }
        final DecisionBuilder b = new DecisionBuilder(pool.get(0) instanceof CardView ? "choose_cards" : "choose_option",
                PendingDecision.Type.DIALOG, null);
        b.prompt = topCaption == null || topCaption.isBlank() ? title : title + "\n" + topCaption;
        addChoiceOptions(b, pool, null);
        b.d.minSelections = Math.max(0, min);
        b.d.maxSelections = max < 0 ? pool.size() : Math.min(max, pool.size());
        b.d.cancellable = false;
        final JsonObject r = await(b);
        final List<T> out = new ArrayList<>();
        if (isCancelled(r)) {
            return out;
        }
        for (final Object o : selectedObjects(b.d, r)) {
            out.add((T) o);
        }
        return out;
    }

    @Override
    @SuppressWarnings("unchecked")
    public <T> OrderResult<T> order(final String title, final String top, final int remainingObjectsMin,
                                    final int remainingObjectsMax, final List<T> sourceChoices, final List<T> destChoices,
                                    final CardView referenceCard, final boolean sideboardingMode,
                                    final boolean showRememberCheckbox) {
        final List<T> pool = new ArrayList<>(sourceChoices);
        if (destChoices != null) {
            pool.addAll(destChoices);
        }
        final DecisionBuilder b = new DecisionBuilder("order_items", PendingDecision.Type.DIALOG, null);
        b.prompt = top == null || top.isBlank() ? title : title + "\n" + top;
        addChoiceOptions(b, pool, null);
        // Forge expresses limits as how many items may stay behind.
        final int n = pool.size();
        final int maxRemaining = remainingObjectsMax <= 0 && remainingObjectsMin <= 0 ? 0 : Math.max(remainingObjectsMax, remainingObjectsMin);
        b.d.minSelections = Math.max(0, n - maxRemaining);
        b.d.maxSelections = Math.max(0, n - Math.max(0, remainingObjectsMin));
        b.d.cancellable = false;
        b.meta.addProperty("ordered", true);
        final JsonObject r = await(b);
        final List<T> out = new ArrayList<>();
        if (isCancelled(r)) {
            out.addAll(pool);
        } else {
            for (final Object o : selectedObjects(b.d, r)) {
                out.add((T) o);
            }
        }
        return new OrderResult<>(out, false);
    }

    @Override
    public Integer getInteger(final String message, final int min, final int max, final boolean sortDesc) {
        return askNumber(message, min, max);
    }

    @Override
    public Integer getInteger(final String message, final int min, final int max, final int cutoff) {
        return askNumber(message, min, max);
    }

    private Integer askNumber(final String message, final int min, final int max) {
        if (max <= min) {
            return min;
        }
        final DecisionBuilder b = new DecisionBuilder("choose_number", PendingDecision.Type.DIALOG, null);
        b.prompt = message;
        b.d.minValue = min;
        b.d.maxValue = max;
        b.d.cancellable = true;
        final JsonObject r = await(b);
        if (isCancelled(r) || !r.has("numberValue")) {
            return null;
        }
        return r.get("numberValue").getAsInt();
    }

    @Override
    public boolean confirm(final CardView c, final String question, final boolean defaultIsYes, final List<String> options) {
        final List<String> opts = options == null || options.size() < 2 ? InputConfirm.defaultOptions : options;
        return askYesNo(question, c, opts.get(0), opts.get(1));
    }

    @Override
    public boolean showConfirmDialog(final String message, final String title, final String yesButtonText,
                                     final String noButtonText, final boolean defaultYes) {
        return askYesNo(title == null ? message : title + ": " + message, null, yesButtonText, noButtonText);
    }

    private boolean askYesNo(final String prompt, final CardView c, final String yes, final String no) {
        final DecisionBuilder b = new DecisionBuilder("confirm", PendingDecision.Type.DIALOG, null);
        b.prompt = prompt;
        b.option("yes", yes, Boolean.TRUE, c == null ? null : StateProjector.cardId(c), null, false);
        b.option("no", no, Boolean.FALSE, null, null, false);
        b.d.minSelections = 1;
        b.d.maxSelections = 1;
        if (c != null) {
            b.meta.addProperty("cardInstanceId", StateProjector.cardId(c));
        }
        final JsonObject r = await(b);
        if (isCancelled(r)) {
            return false;
        }
        if (r.has("confirmed") && !r.get("confirmed").isJsonNull()) {
            return r.get("confirmed").getAsBoolean();
        }
        final List<Object> sel = selectedObjects(b.d, r);
        return !sel.isEmpty() && Boolean.TRUE.equals(sel.get(0));
    }

    @Override
    public int showOptionDialog(final String message, final String title, final FSkinProp icon, final List<String> options,
                                final int defaultOption) {
        final DecisionBuilder b = new DecisionBuilder("choose_option", PendingDecision.Type.DIALOG, null);
        b.prompt = title == null ? message : title + ": " + message;
        for (int i = 0; i < options.size(); i++) {
            b.option("o" + i, options.get(i), i, null, null, false);
        }
        b.d.minSelections = 1;
        b.d.maxSelections = 1;
        final JsonObject r = await(b);
        final List<Object> sel = selectedObjects(b.d, r);
        return isCancelled(r) || sel.isEmpty() ? -1 : (Integer) sel.get(0);
    }

    @Override
    public String showInputDialog(final String message, final String title, final FSkinProp icon, final String initialInput,
                                  final List<String> inputOptions, final boolean isNumeric) {
        if (inputOptions != null && !inputOptions.isEmpty()) {
            final int idx = showOptionDialog(message, title, icon, inputOptions, 0);
            return idx < 0 ? null : inputOptions.get(idx);
        }
        if (isNumeric) {
            final Integer v = askNumber(title == null ? message : title + ": " + message, Integer.MIN_VALUE / 2, Integer.MAX_VALUE / 2);
            return v == null ? null : Integer.toString(v);
        }
        final DecisionBuilder b = new DecisionBuilder("input_text", PendingDecision.Type.DIALOG, null);
        b.prompt = title == null ? message : title + ": " + message;
        b.d.cancellable = true;
        if (initialInput != null) {
            b.meta.addProperty("initialText", initialInput);
        }
        final JsonObject r = await(b);
        if (isCancelled(r) || !r.has("textValue")) {
            return null;
        }
        return r.get("textValue").getAsString();
    }

    @Override
    public SpellAbilityView getAbilityToPlay(final CardView hostCard, final List<SpellAbilityView> abilities,
                                             final ITriggerEvent triggerEvent) {
        if (abilities == null || abilities.isEmpty()) {
            return null;
        }
        // Same as Forge's desktop client: a lone ability is used directly unless Forge asks to confirm it.
        if (abilities.size() == 1 && !abilities.get(0).promptIfOnlyPossibleAbility()) {
            return abilities.get(0);
        }
        final DecisionBuilder b = new DecisionBuilder("choose_option", PendingDecision.Type.DIALOG, null);
        b.prompt = "Choose an ability of " + hostCard.getCurrentState().getName();
        for (int i = 0; i < abilities.size(); i++) {
            b.option("o" + i, abilities.get(i).getDescription(), abilities.get(i), StateProjector.cardId(hostCard), null, false);
        }
        b.d.minSelections = 1;
        b.d.maxSelections = 1;
        b.d.cancellable = true;
        final JsonObject r = await(b);
        final List<Object> sel = selectedObjects(b.d, r);
        return isCancelled(r) || sel.isEmpty() ? null : (SpellAbilityView) sel.get(0);
    }

    @Override
    public GameEntityView chooseSingleEntityForEffect(final String title, final List<? extends GameEntityView> optionList,
                                                      final DelayedReveal delayedReveal, final boolean isOptional) {
        if (optionList == null || optionList.isEmpty()) {
            return null;
        }
        final DecisionBuilder b = new DecisionBuilder("choose_cards", PendingDecision.Type.DIALOG, null);
        b.prompt = title;
        addRevealMeta(b, delayedReveal);
        addChoiceOptions(b, optionList, null);
        b.d.minSelections = isOptional ? 0 : 1;
        b.d.maxSelections = 1;
        b.d.cancellable = isOptional;
        final JsonObject r = await(b);
        final List<Object> sel = selectedObjects(b.d, r);
        if (isCancelled(r) || sel.isEmpty()) {
            return isOptional ? null : optionList.get(0);
        }
        return (GameEntityView) sel.get(0);
    }

    @Override
    public List<GameEntityView> chooseEntitiesForEffect(final String title, final List<? extends GameEntityView> optionList,
                                                        final int min, final int max, final DelayedReveal delayedReveal) {
        final List<GameEntityView> out = new ArrayList<>();
        if (optionList == null || optionList.isEmpty()) {
            return out;
        }
        final DecisionBuilder b = new DecisionBuilder("choose_cards", PendingDecision.Type.DIALOG, null);
        b.prompt = title;
        addRevealMeta(b, delayedReveal);
        addChoiceOptions(b, optionList, null);
        b.d.minSelections = Math.max(0, min);
        b.d.maxSelections = Math.min(max, optionList.size());
        b.d.cancellable = min == 0;
        final JsonObject r = await(b);
        if (isCancelled(r)) {
            return out;
        }
        for (final Object o : selectedObjects(b.d, r)) {
            out.add((GameEntityView) o);
        }
        return out;
    }

    @Override
    public List<CardView> manipulateCardList(final String title, final Iterable<CardView> cards,
                                             final Iterable<CardView> manipulable, final boolean toTop,
                                             final boolean toBottom, final boolean toAnywhere) {
        final List<CardView> pool = new ArrayList<>();
        cards.forEach(pool::add);
        final DecisionBuilder b = new DecisionBuilder("order_items", PendingDecision.Type.DIALOG, null);
        b.prompt = title;
        addChoiceOptions(b, pool, null);
        final JsonArray movable = new JsonArray();
        for (final CardView c : manipulable) {
            final int idx = pool.indexOf(c);
            if (idx >= 0) {
                movable.add("o" + idx);
            }
        }
        b.meta.add("manipulableIds", movable);
        b.meta.addProperty("ordered", true);
        b.d.minSelections = pool.size();
        b.d.maxSelections = pool.size();
        final JsonObject r = await(b);
        if (isCancelled(r)) {
            return pool;
        }
        final List<CardView> out = new ArrayList<>();
        for (final Object o : selectedObjects(b.d, r)) {
            out.add((CardView) o);
        }
        return out;
    }

    @Override
    public Map<CardView, Integer> assignCombatDamage(final CardView attacker, final List<CardView> blockers, final int damage,
                                                     final GameEntityView defender, final boolean overrideOrder,
                                                     final boolean maySkip) {
        // Mana Lab replaces Forge's assignment dialog (VAssignCombatDamage): the targets in Forge's
        // order with Forge's lethal amounts, validated in GameSession the way that dialog does.
        final Game game = controller.getGame();
        final Card att = game.findById(attacker.getId());
        final boolean deathtouch = att != null && att.hasKeyword(forge.game.keyword.Keyword.DEATHTOUCH);
        final boolean trample = att != null && att.hasKeyword(forge.game.keyword.Keyword.TRAMPLE);
        final boolean divideAny = overrideOrder && att != null && att.hasKeyword("You may assign CARDNAME's combat damage divided as you choose among "
                + "defending player and/or any number of creatures they control.");
        final DecisionBuilder b = new DecisionBuilder("assign_damage", PendingDecision.Type.DIALOG, null);
        b.prompt = "Assign " + damage + " combat damage from " + attacker.getCurrentState().getName();
        b.option("auto", "Use Forge's recommended assignment", "auto", StateProjector.cardId(attacker), null, false);
        if (maySkip) {
            b.option("skip", "Assign another creature's damage first", "skip", null, null, false);
        }
        final List<String> targets = new ArrayList<>();
        final Map<String, Integer> lethal = new LinkedHashMap<>();
        final JsonObject lethalMeta = new JsonObject();
        int i = 0;
        for (final CardView c : blockers) {
            final String id = "t" + i++;
            b.option(id, c.getCurrentState().getName(), c, StateProjector.cardId(c), null, false);
            final int l = deathtouch ? Math.min(1, Math.max(0, c.getLethalDamage())) : Math.max(0, c.getLethalDamage());
            targets.add(id);
            lethal.put(id, l);
            lethalMeta.addProperty(id, l);
        }
        if (defender != null && (trample || divideAny)) {
            final String label = defender instanceof PlayerView pv ? pv.getName() : defender instanceof CardView cv ? cv.getCurrentState().getName() : "Defender";
            b.option("defender", label, DEFENDER, defender instanceof CardView cv ? StateProjector.cardId(cv) : null,
                    defender instanceof PlayerView pv ? StateProjector.playerId(pv) : null, false);
            targets.add("defender");
            final int l = defender instanceof PlayerView pv ? pv.getLife() : Integer.MAX_VALUE;
            lethal.put("defender", l);
            lethalMeta.addProperty("defender", l);
        }
        b.d.minSelections = 0;
        b.d.maxSelections = 1;
        b.d.assignAmount = damage;
        b.d.assignTargets = targets;
        b.d.assignLethal = lethal;
        // Forge's dialog: blockers in order unless the order is overridden; with "divided as you
        // choose" anything goes; otherwise the defender only after every blocker has lethal.
        b.d.assignOrdered = !overrideOrder;
        b.d.assignDefenderNeedsLethal = !divideAny;
        b.d.assignChoiceIds = maySkip ? java.util.Set.of("auto", "skip") : java.util.Set.of("auto");
        final JsonArray bl = new JsonArray();
        blockers.forEach(c -> bl.add(StateProjector.cardId(c)));
        b.meta.add("blockerIds", bl);
        b.meta.addProperty("damage", damage);
        b.meta.addProperty("defenderId", StateProjector.entityId(defender));
        b.meta.addProperty("manualAssignmentSupported", true);
        final JsonArray order = new JsonArray();
        targets.forEach(order::add);
        b.meta.add("targets", order);
        b.meta.add("lethal", lethalMeta);
        b.meta.addProperty("ordered", !overrideOrder);
        b.meta.addProperty("deathtouch", deathtouch);
        final JsonObject r = await(b);
        if (isCancelled(r)) {
            return recommendedDamage(attacker, blockers, damage, defender, overrideOrder);
        }
        if (r.has("assignments") && r.get("assignments").isJsonObject()) {
            final Map<CardView, Integer> out = new HashMap<>();
            for (final Map.Entry<String, JsonElement> e : r.getAsJsonObject("assignments").entrySet()) {
                final int v = e.getValue().getAsInt();
                if (v <= 0) {
                    continue;
                }
                final Object o = b.d.options.get(e.getKey());
                // PlayerControllerHuman maps a null key to the defender.
                out.merge(o == DEFENDER ? null : (CardView) o, v, Integer::sum);
            }
            return out;
        }
        final List<Object> sel = selectedObjects(b.d, r);
        if (!sel.isEmpty() && "skip".equals(sel.get(0))) {
            return null;
        }
        return recommendedDamage(attacker, blockers, damage, defender, overrideOrder);
    }

    private static final Object DEFENDER = new Object();

    private Map<CardView, Integer> recommendedDamage(final CardView attacker, final List<CardView> blockers, final int damage,
                                                     final GameEntityView defender, final boolean overrideOrder) {
        final Game game = controller.getGame();
        final Card att = game.findById(attacker.getId());
        final CardCollection bl = new CardCollection();
        for (final CardView v : blockers) {
            final Card c = game.findById(v.getId());
            if (c != null) {
                bl.add(c);
            }
        }
        GameEntity def = null;
        if (defender instanceof PlayerView pv) {
            def = game.getPlayer(pv);
        } else if (defender instanceof CardView cv) {
            def = game.findById(cv.getId());
        }
        final Map<Card, Integer> m = ComputerUtilCombat.distributeAIDamage(controller.getPlayer(), att, bl, null, damage, def, overrideOrder);
        final Map<CardView, Integer> out = new HashMap<>();
        for (final Map.Entry<Card, Integer> e : m.entrySet()) {
            out.put(e.getKey() == null ? null : e.getKey().getView(), e.getValue());
        }
        return out;
    }

    @Override
    public Map<Object, Integer> assignGenericAmount(final CardView effectSource, final Map<Object, Integer> target,
                                                    final int amount, final boolean atLeastOne, final String amountLabel) {
        final DecisionBuilder b = new DecisionBuilder("assign_damage", PendingDecision.Type.DIALOG, null);
        b.prompt = "Divide " + amount + " " + (amountLabel == null ? "" : amountLabel) + " from " + effectSource.getCurrentState().getName();
        int i = 0;
        final List<Object> keys = new ArrayList<>(target.keySet());
        for (final Object k : keys) {
            final String cardId = k instanceof CardView c ? StateProjector.cardId(c) : null;
            final String playerId = k instanceof PlayerView p ? StateProjector.playerId(p) : null;
            b.option("o" + i++, labelOf(k), k, cardId, playerId, false);
        }
        b.d.minSelections = 0;
        b.d.maxSelections = keys.size();
        // The constraints Forge asked for; GameSession checks the answer against them.
        b.d.assignAmount = amount;
        b.d.assignAtLeastOne = atLeastOne;
        b.meta.addProperty("amount", amount);
        b.meta.addProperty("atLeastOne", atLeastOne);
        b.meta.addProperty("expects", "assignments");
        final JsonObject r = await(b);
        final Map<Object, Integer> out = new HashMap<>();
        if (!isCancelled(r) && r.has("assignments") && r.get("assignments").isJsonObject()) {
            for (final Map.Entry<String, JsonElement> e : r.getAsJsonObject("assignments").entrySet()) {
                out.put(b.d.options.get(e.getKey()), e.getValue().getAsInt());
            }
            return out;
        }
        // Only reached when the game is being torn down; the value is never used for play.
        out.put(keys.get(0), amount);
        return out;
    }

    @Override
    public <T> List<T> insertInList(final String title, final T newItem, final List<T> oldItems) {
        return super.insertInList(title, newItem, oldItems);
    }

    @Override
    public List<PaperCard> sideboard(final CardPool sideboard, final CardPool main, final String message) {
        return null; // single games only: no sideboarding between games
    }

    // ------------------------------------------------------------------ cosmetic callbacks

    @Override protected void updateCurrentPlayer(final PlayerView player) {}
    @Override public void openView(final TrackableCollection<PlayerView> myPlayers) {}
    @Override public void showCombat() {}
    @Override public void alertUser() {}
    @Override public void finishGame() {}
    @Override public void setPanelSelection(final CardView hostCard) {}
    @Override public void setCard(final CardView card) {}
    @Override public void setPlayerAvatar(final LobbyPlayer player, final IHasIcon ihi) {}

    // ------------------------------------------------------------------ helpers

    private static String labelOf(final Object o) {
        if (o instanceof CardView c) {
            return c.getCurrentState() == null ? "Card " + c.getId() : c.getCurrentState().getName();
        }
        if (o instanceof PlayerView p) {
            return p.getName();
        }
        if (o instanceof SpellAbilityView sa) {
            return sa.getDescription();
        }
        return String.valueOf(o);
    }

    private static <T> List<String> labels(final List<T> items, final FSerializableFunction<T, String> display) {
        final List<String> out = new ArrayList<>();
        for (final T t : items) {
            out.add(display != null ? display.apply(t) : labelOf(t));
        }
        return out;
    }

    private <T> void addChoiceOptions(final DecisionBuilder b, final List<T> choices, final FSerializableFunction<T, String> display) {
        for (int i = 0; i < choices.size(); i++) {
            final T c = choices.get(i);
            final String label = display != null ? display.apply(c) : labelOf(c);
            final String cardId = c instanceof CardView cv ? StateProjector.cardId(cv)
                    : c instanceof SpellAbilityView sa && sa.getHostCard() != null ? StateProjector.cardId(sa.getHostCard()) : null;
            final String playerId = c instanceof PlayerView pv ? StateProjector.playerId(pv) : null;
            b.option("o" + i, label, c, cardId, playerId, false);
        }
    }

    private void addRevealMeta(final DecisionBuilder b, final DelayedReveal reveal) {
        if (reveal == null) {
            return;
        }
        final JsonArray cards = new JsonArray();
        final Collection<CardView> revealed = reveal.getCards();
        if (revealed != null) {
            for (final CardView c : revealed) {
                cards.add(StateProjector.projectCard(c, null, true));
            }
        }
        b.meta.add("revealedCards", cards);
        b.meta.addProperty("revealMessage", reveal.getMessagePrefix());
    }

    /** Collects a decision's options as both protocol JSON and an id -> Forge object map. */
    final class DecisionBuilder {
        final PendingDecision d;
        final JsonArray opts = new JsonArray();
        final JsonObject meta = new JsonObject();
        String prompt = "";

        DecisionBuilder(final String kind, final PendingDecision.Type type, final Input input) {
            d = session.newDecision(playerId(), kind, type, BridgeGuiGame.this, input);
        }

        DecisionBuilder option(final String id, final String label, final Object obj, final String cardId,
                               final String playerId, final boolean disabled) {
            if (d.options.containsKey(id)) {
                return this;
            }
            d.options.put(id, obj);
            final JsonObject o = new JsonObject();
            o.addProperty("id", id);
            o.addProperty("label", label == null ? id : label);
            if (cardId != null) {
                o.addProperty("cardInstanceId", cardId);
            }
            if (playerId != null) {
                o.addProperty("playerId", playerId);
            }
            if (disabled) {
                o.addProperty("disabled", true);
            }
            opts.add(o);
            return this;
        }

        void cardOption(final CardView c, final String label) {
            final String id = StateProjector.cardId(c);
            option("card:" + id, label, c, id, null, false);
        }

        void trackableOption(final TrackableObject t) {
            if (t instanceof PlayerView p) {
                option("player:" + StateProjector.playerId(p), p.getName(), p, null, StateProjector.playerId(p), false);
            } else if (t instanceof CardView c) {
                cardOption(c, c.getCurrentState().getName());
            } else if (t instanceof StackItemView s) {
                option("stack:s" + s.getId(), s.getText(), s, StateProjector.cardId(s.getSourceCard()), null, false);
            }
        }

        JsonObject toRequest() {
            final JsonObject r = new JsonObject();
            r.addProperty("decisionId", d.decisionId);
            r.addProperty("gameId", session.id());
            r.addProperty("stateRevision", d.stateRevision);
            r.addProperty("playerId", d.playerId);
            r.addProperty("kind", d.kind);
            r.addProperty("prompt", prompt == null ? "" : prompt);
            r.add("options", opts);
            if (d.type == PendingDecision.Type.DIALOG || d.maxSelections != Integer.MAX_VALUE) {
                r.addProperty("minSelections", d.minSelections);
                r.addProperty("maxSelections", d.maxSelections);
            }
            if (d.minValue != null) {
                r.addProperty("minValue", d.minValue);
            }
            if (d.maxValue != null) {
                r.addProperty("maxValue", d.maxValue);
            }
            r.addProperty("cancellable", d.cancellable);
            r.addProperty("interaction", d.type == PendingDecision.Type.INPUT ? "prompt" : "dialog");
            r.add("metadata", meta);
            d.request = r;
            return r;
        }
    }
}
