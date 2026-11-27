package dev.manalab.bridge.game;

import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.atomic.AtomicLong;

import com.google.common.eventbus.Subscribe;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import dev.manalab.bridge.engine.BridgeAiPlayer;
import dev.manalab.bridge.engine.DeckLoader;
import dev.manalab.bridge.engine.ForgeRuntime;
import dev.manalab.bridge.game.StateProjector.Perspective;
import dev.manalab.bridge.protocol.JsonRpcServer;
import dev.manalab.bridge.protocol.RpcException;
import forge.LobbyPlayer;
import forge.deck.Deck;
import forge.game.Game;
import forge.game.GameEndReason;
import forge.game.GameOutcome;
import forge.game.GameRules;
import forge.game.GameType;
import forge.game.Match;
import forge.game.card.Card;
import forge.game.card.CardView;
import forge.game.event.GameEvent;
import forge.game.event.GameEventGameOutcome;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.player.PlayerStatistics;
import forge.game.player.PlayerView;
import forge.game.player.RegisteredPlayer;
import forge.game.spellability.StackItemView;
import forge.player.PlayerControllerHuman;
import forge.util.MyRandom;

/**
 * One Forge game hosted by the bridge: Human vs AI, AI vs AI (spectated) or hot-seat Human vs Human.
 *
 * <p>Threads: the game runs on its own thread inside Forge. Forge's input prompts are shown and
 * answered on {@code forge-edt}. RPC handlers only validate and hand work to those threads, so the
 * protocol stays responsive while the game waits for a decision.</p>
 */
public final class GameSession {

    public enum PerspectiveMode { PLAYER, SPECTATOR, DECIDER }

    private record Seat(String name, String controller, Deck deck, String aiProfile) {}

    private final String id;
    private final JsonRpcServer rpc;
    private final ExecutorService edt;
    private final List<Seat> seats;
    private final Match match;
    private final Game game;
    private final List<Player> players = new ArrayList<>();
    private final List<BridgeGuiGame> guis = new ArrayList<>(); // index = seat, null for AI seats
    private final PerspectiveMode perspectiveMode;
    private final int perspectiveSeat;
    private final boolean revealHands;
    private final Long seed;

    private final AtomicLong revision = new AtomicLong();
    private final AtomicLong decisionCounter = new AtomicLong();
    private final AtomicLong eventSequence = new AtomicLong();
    private final Map<String, PendingDecision> pending = new ConcurrentHashMap<>();
    private final Set<String> completedDecisionIds = ConcurrentHashMap.newKeySet();
    private volatile String status = "initializing";
    private volatile boolean terminated;
    private volatile boolean cancelled;
    private volatile String lastDeciderPlayerId;
    private volatile long lastStateEmitNanos;
    private volatile long startedAt;
    private Thread gameThread;

    // Spectator playback (applies at event boundaries on the game thread; never changes rules).
    private final Object playbackLock = new Object();
    private volatile boolean paused;
    private volatile int delayMs;
    /** Human players whose concession waits for the next moment Forge waits for them. */
    private final java.util.Set<String> concedeRequested = java.util.concurrent.ConcurrentHashMap.newKeySet();
    private volatile int stepsAllowed;

    private GameSession(final String id, final JsonRpcServer rpc, final List<Seat> seats, final PerspectiveMode mode,
                        final int perspectiveSeat, final boolean revealHands, final Integer startingSeat, final Long seed) {
        this.id = id;
        this.rpc = rpc;
        this.edt = ForgeRuntime.gui().edt();
        this.seats = seats;
        this.perspectiveMode = mode;
        this.perspectiveSeat = perspectiveSeat;
        this.revealHands = revealHands;
        this.seed = seed;

        final List<RegisteredPlayer> registered = new ArrayList<>();
        for (int i = 0; i < seats.size(); i++) {
            final Seat s = seats.get(i);
            final LobbyPlayer lp;
            if ("human".equals(s.controller())) {
                lp = new BridgeHumanPlayer(s.name());
            } else {
                lp = new BridgeAiPlayer(s.name(), s.aiProfile(),
                        startingSeat == null ? null : g -> g.getPlayers().get(startingSeat));
            }
            final RegisteredPlayer rp = new RegisteredPlayer(s.deck());
            rp.setPlayer(lp);
            registered.add(rp);
        }
        final GameRules rules = new GameRules(GameType.Constructed);
        rules.setGamesPerMatch(1);
        // Forge would otherwise reveal, to every player, which cards of the AI's deck it plays
        // poorly: that names cards in the opponent's library (hidden information).
        rules.setWarnAboutAICards(false);
        this.match = new Match(rules, registered, "ManaLab-" + id);
        this.game = match.createGame();
        players.addAll(game.getPlayers());

        for (int i = 0; i < players.size(); i++) {
            final Player p = players.get(i);
            if (p.getController() instanceof PlayerControllerHuman hc) {
                final BridgeGuiGame gui = new BridgeGuiGame(this);
                hc.setGui(gui);
                gui.setGameView(null);
                gui.setGameView(game.getView());
                gui.setOriginalGameController(p.getView(), hc);
                gui.bind(hc, p.getView());
                // Forge's yield bookkeeping (e.g. "pass until end of turn") listens to game events.
                game.subscribeToEvents(hc.getYieldController());
                guis.add(gui);
            } else {
                guis.add(null);
            }
        }
        for (final Player p : players) {
            p.updateOpponentsForView();
        }
        game.subscribeToEvents(new Listener());
    }

    /** Validates params, loads decks and builds the (not yet started) game. */
    public static GameSession create(final String id, final JsonObject params, final JsonRpcServer rpc) throws RpcException {
        if (!params.has("players") || !params.get("players").isJsonArray()) {
            throw RpcException.invalidParams("players[] is required");
        }
        final JsonArray ps = params.getAsJsonArray("players");
        if (ps.size() != 2) {
            throw new RpcException(RpcException.UNSUPPORTED, "Only two-player games are supported");
        }
        final List<Seat> seats = new ArrayList<>();
        for (int i = 0; i < ps.size(); i++) {
            final JsonObject p = ps.get(i).getAsJsonObject();
            final String controller = p.has("controller") ? p.get("controller").getAsString() : "ai";
            if (!"human".equals(controller) && !"ai".equals(controller)) {
                throw RpcException.invalidParams("controller must be 'human' or 'ai'");
            }
            if (!p.has("deck")) {
                throw RpcException.invalidParams("players[" + i + "].deck (Forge .dck text) is required");
            }
            final Deck deck = DeckLoader.parse(p.get("deck").getAsString());
            final JsonObject report = DeckLoader.validate(deck);
            if (report.getAsJsonArray("unsupportedCards").size() > 0) {
                throw new RpcException(RpcException.DECK_INVALID, "Deck contains cards Forge does not implement", report);
            }
            final String name = p.has("name") ? p.get("name").getAsString() : (controller.equals("human") ? "Player " + (i + 1) : "AI " + (i + 1));
            final String profile = p.has("aiProfile") && !p.get("aiProfile").isJsonNull() ? p.get("aiProfile").getAsString() : null;
            seats.add(new Seat(name, controller, deck, profile));
        }

        PerspectiveMode mode = PerspectiveMode.SPECTATOR;
        int perspectiveSeat = -1;
        boolean reveal = false;
        final long humans = seats.stream().filter(s -> "human".equals(s.controller())).count();
        if (params.has("perspective") && params.get("perspective").isJsonObject()) {
            final JsonObject per = params.getAsJsonObject("perspective");
            final String type = per.has("type") ? per.get("type").getAsString() : "spectator";
            switch (type) {
                case "player" -> {
                    mode = PerspectiveMode.PLAYER;
                    perspectiveSeat = per.has("seat") ? per.get("seat").getAsInt() : 0;
                    if (perspectiveSeat < 0 || perspectiveSeat > 1) {
                        throw RpcException.invalidParams("perspective.seat must be 0 or 1");
                    }
                }
                case "decider" -> mode = PerspectiveMode.DECIDER;
                case "spectator" -> reveal = per.has("revealHands") && per.get("revealHands").getAsBoolean();
                default -> throw RpcException.invalidParams("Unknown perspective type " + type);
            }
        } else if (humans == 1) {
            mode = PerspectiveMode.PLAYER;
            perspectiveSeat = "human".equals(seats.get(0).controller()) ? 0 : 1;
        } else if (humans == 2) {
            mode = PerspectiveMode.DECIDER;
        }
        final Integer startingSeat = params.has("startingSeat") && !params.get("startingSeat").isJsonNull()
                ? params.get("startingSeat").getAsInt() : null;
        final Long seed = params.has("seed") && !params.get("seed").isJsonNull() ? params.get("seed").getAsLong() : null;
        final GameSession s = new GameSession(id, rpc, seats, mode, perspectiveSeat, reveal, startingSeat, seed);
        if (params.has("playback") && params.get("playback").isJsonObject()) {
            s.setPlayback(params.getAsJsonObject("playback"));
        }
        return s;
    }

    public String id() {
        return id;
    }

    ExecutorService edt() {
        return edt;
    }

    public boolean isTerminated() {
        return terminated;
    }

    public boolean isFinished() {
        return "completed".equals(status) || "cancelled".equals(status) || "failed".equals(status);
    }

    public JsonObject describe() {
        final JsonObject o = new JsonObject();
        o.addProperty("gameId", id);
        o.addProperty("status", status);
        final JsonArray arr = new JsonArray();
        for (int i = 0; i < players.size(); i++) {
            final JsonObject p = new JsonObject();
            p.addProperty("seat", i);
            p.addProperty("playerId", StateProjector.playerId(players.get(i).getView()));
            p.addProperty("name", players.get(i).getName());
            p.addProperty("controller", seats.get(i).controller());
            p.addProperty("deckName", seats.get(i).deck().getName());
            if (guis.get(i) != null) {
                p.add("priorityStops", guis.get(i).stopsJson());
            }
            arr.add(p);
        }
        o.add("players", arr);
        o.addProperty("perspective", perspectiveMode.name().toLowerCase());
        o.addProperty("seed", seed == null ? null : Long.toString(seed));
        return o;
    }

    // ------------------------------------------------------------------ lifecycle

    public synchronized void start() throws RpcException {
        if (gameThread != null) {
            throw new RpcException(RpcException.BUSY, "Game already started");
        }
        if (seed != null) {
            MyRandom.setRandom(new Random(seed));
        }
        // Forge treats threads named "Game..." as its game thread (ThreadUtil.isGameThread); the
        // match runs on one in Forge's own clients, so name ours the same way.
        gameThread = new Thread(this::runGame, "Game-session-" + id);
        gameThread.setDaemon(true);
        status = "running";
        startedAt = System.currentTimeMillis();
        gameThread.start();
    }

    private void runGame() {
        emitState(true);
        String failure = null;
        try {
            match.startGame(game);
        } catch (final RuntimeException | Error e) {
            if (!cancelled) {
                failure = e.getClass().getSimpleName() + ": " + e.getMessage();
                System.err.println("[bridge] game " + id + " failed");
                e.printStackTrace(System.err);
            }
        }
        terminated = true;
        releaseAll();
        status = cancelled ? "cancelled" : failure != null ? "failed" : "completed";
        emitState(true);
        rpc.notify("game.completed", outcome(failure));
    }

    private JsonObject outcome(final String failure) {
        final JsonObject o = new JsonObject();
        o.addProperty("gameId", id);
        o.addProperty("status", status);
        final GameOutcome go = game.getOutcome();
        String result;
        Integer winnerSeat = null;
        if (cancelled) {
            result = "cancelled";
        } else if (failure != null || go == null) {
            result = "error";
        } else if (go.isDraw()) {
            result = "draw";
        } else {
            result = "win";
            for (int i = 0; i < players.size(); i++) {
                if (go.isWinner(players.get(i).getRegisteredPlayer())) {
                    winnerSeat = i;
                }
            }
        }
        o.addProperty("outcome", result);
        o.addProperty("winnerSeat", winnerSeat);
        o.addProperty("winnerPlayerId", winnerSeat == null ? null : StateProjector.playerId(players.get(winnerSeat).getView()));
        o.addProperty("reason", go != null && go.getWinCondition() != null ? go.getWinCondition().name() : null);
        o.addProperty("turns", go != null ? go.getLastTurnNumber() : game.getPhaseHandler().getTurn());
        o.addProperty("durationMs", System.currentTimeMillis() - startedAt);
        o.addProperty("error", failure);
        final JsonArray ps = new JsonArray();
        for (int i = 0; i < players.size(); i++) {
            final Player p = players.get(i);
            final JsonObject pj = new JsonObject();
            pj.addProperty("seat", i);
            pj.addProperty("playerId", StateProjector.playerId(p.getView()));
            pj.addProperty("life", p.getLife());
            PlayerStatistics stats = null;
            if (go != null) {
                for (final Map.Entry<RegisteredPlayer, PlayerStatistics> e : go) {
                    if (e.getKey() == p.getRegisteredPlayer()) {
                        stats = e.getValue();
                    }
                }
            }
            pj.addProperty("mulligans", stats == null ? null : stats.getMulliganCount());
            pj.addProperty("lossReason", stats != null && stats.getOutcome() != null && stats.getOutcome().lossState != null
                    ? stats.getOutcome().lossState.name() : null);
            ps.add(pj);
        }
        o.add("players", ps);
        return o;
    }

    public void cancel() {
        cancelled = true;
        terminated = true;
        if (!game.isGameOver()) {
            game.setGameOver(GameEndReason.Draw);
        }
        releaseAll();
        synchronized (playbackLock) {
            paused = false;
            playbackLock.notifyAll();
        }
        final Thread t = gameThread;
        if (t != null) {
            new Thread(() -> {
                try {
                    t.join(5000);
                } catch (final InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
                if (t.isAlive()) {
                    t.interrupt();
                }
            }, "game-reaper-" + id).start();
        } else {
            status = "cancelled";
        }
    }

    /**
     * Replaces the board with a Forge game state (Forge's puzzle / developer-mode format, e.g.
     * {@code humanbattlefield=Island|Id:10;Psychic Venom|AttachedTo:10}; "human" is seat 0, "ai"
     * seat 1). Like Forge's developer mode it is only allowed while a human player holds priority,
     * i.e. while the game thread is parked waiting for them. For regression scenarios and tests.
     */
    public JsonObject setupState(final String text) throws RpcException {
        final PendingDecision open;
        synchronized (this) {
            if (terminated || !"running".equals(status)) {
                throw new RpcException(RpcException.INVALID_DECISION, "The game is not running");
            }
            open = pending.values().stream()
                    .filter(d -> d.type == PendingDecision.Type.INPUT && "priority".equals(d.kind))
                    .findFirst().orElse(null);
            if (open == null) {
                throw new RpcException(RpcException.INVALID_DECISION, "A state can only be set up while a human player holds priority");
            }
        }
        final forge.game.GameState state = new forge.game.GameState();
        state.parse(java.util.Arrays.asList(text.split("\\r?\\n")));
        final java.util.concurrent.CompletableFuture<Void> done = new java.util.concurrent.CompletableFuture<>();
        // Runs on one of Forge's game threads, as in Forge's own developer mode.
        forge.util.ThreadUtil.invokeInGameThread(() -> {
            try {
                state.applyToGame(game);
                done.complete(null);
            } catch (final RuntimeException | Error e) {
                done.completeExceptionally(e);
            }
        });
        try {
            done.get(30, java.util.concurrent.TimeUnit.SECONDS);
        } catch (final java.util.concurrent.ExecutionException e) {
            throw new RpcException(RpcException.INVALID_PARAMS, "Forge could not apply the state: " + e.getCause());
        } catch (final Exception e) {
            throw new RpcException(RpcException.INTERNAL_ERROR, "Applying the state failed: " + e);
        }
        // The open prompt still shows the old board; let Forge redraw it (republished if it changed).
        final BridgeGuiGame gui = open.gui;
        edt.execute(() -> {
            final forge.gamemodes.match.input.Input input = gui.controller().getInputProxy().getInput();
            if (input != null) {
                input.showMessageInitial();
            }
        });
        emitState(true);
        final JsonObject r = new JsonObject();
        r.addProperty("applied", true);
        return r;
    }

    public void concede(final String playerId) throws RpcException {
        final BridgeGuiGame gui = guiFor(playerId);
        if (gui == null) {
            throw new RpcException(RpcException.INVALID_PARAMS, "Only a human seat can concede: " + playerId);
        }
        // Forge's concede() changes the game, so it must not run while the game thread is busy (the
        // AI acting, a spell resolving): that raced and ended games with a
        // ConcurrentModificationException. Concede now if the game thread is parked waiting for this
        // player; otherwise at the moment Forge next waits for them.
        synchronized (this) {
            final PendingDecision d = pending.remove(playerId);
            if (d == null) {
                concedeRequested.add(playerId);
                return;
            }
            completedDecisionIds.add(d.decisionId);
            edt.execute(() -> {
                try {
                    gui.controller().concede();
                } finally {
                    if (d.type == PendingDecision.Type.DIALOG) {
                        d.future.complete(cancelledAnswer());
                    }
                }
            });
        }
    }

    private static JsonObject cancelledAnswer() {
        final JsonObject c = new JsonObject();
        c.addProperty("cancelled", true);
        return c;
    }

    /**
     * Applies a deferred concession instead of publishing d. Runs where the decision is published:
     * on forge-edt for prompts (the game thread is about to wait on the input) or on the asking
     * game thread for dialogs; either way the game thread is not changing the game meanwhile.
     */
    private boolean applyDeferredConcession(final PendingDecision d) {
        if (!concedeRequested.remove(d.playerId)) {
            return false;
        }
        completedDecisionIds.add(d.decisionId);
        final BridgeGuiGame gui = guiFor(d.playerId);
        try {
            if (gui != null) {
                gui.controller().concede();
            }
        } finally {
            if (d.type == PendingDecision.Type.DIALOG) {
                d.future.complete(cancelledAnswer());
            }
        }
        return true;
    }

    /** Releases every waiting thread: open questions and Forge input latches. */
    private void releaseAll() {
        for (final PendingDecision d : pending.values()) {
            if (d.type == PendingDecision.Type.DIALOG) {
                final JsonObject c = new JsonObject();
                c.addProperty("cancelled", true);
                d.future.complete(c);
            }
        }
        pending.clear();
        for (final BridgeGuiGame g : guis) {
            if (g != null) {
                g.controller().getInputQueue().onGameOver(true);
            }
        }
    }

    // ------------------------------------------------------------------ state

    private Perspective currentPerspective() {
        return switch (perspectiveMode) {
            case PLAYER -> Perspective.of(players.get(perspectiveSeat).getView());
            case SPECTATOR -> Perspective.spectator(revealHands);
            case DECIDER -> {
                final String decider = lastDeciderPlayerId;
                PlayerView pv = null;
                for (final Player p : players) {
                    if (StateProjector.playerId(p.getView()).equals(decider)) {
                        pv = p.getView();
                    }
                }
                if (pv == null) {
                    for (int i = 0; i < guis.size(); i++) {
                        if (guis.get(i) != null) {
                            pv = players.get(i).getView();
                            break;
                        }
                    }
                }
                yield pv == null ? Perspective.spectator(false) : Perspective.of(pv);
            }
        };
    }

    private Perspective perspectiveFor(final String viewer) throws RpcException {
        if (viewer == null) {
            return currentPerspective();
        }
        if ("spectator".equals(viewer)) {
            if (perspectiveMode != PerspectiveMode.SPECTATOR) {
                throw new RpcException(RpcException.INVALID_PARAMS, "Spectator view is only available for spectated games");
            }
            return Perspective.spectator(revealHands);
        }
        for (int i = 0; i < players.size(); i++) {
            if (StateProjector.playerId(players.get(i).getView()).equals(viewer)) {
                if (perspectiveMode == PerspectiveMode.PLAYER && i != perspectiveSeat) {
                    // A Human-vs-AI client may not peek at the AI's hand.
                    throw new RpcException(RpcException.INVALID_PARAMS, "This game is viewed from seat " + perspectiveSeat);
                }
                return Perspective.of(players.get(i).getView());
            }
        }
        throw new RpcException(RpcException.NOT_FOUND, "Unknown viewer " + viewer);
    }

    public JsonObject getState(final String viewer) throws RpcException {
        final Perspective who = perspectiveFor(viewer);
        return StateProjector.project(game.getView(), id, revision.get(), statusForState(), who);
    }

    private String statusForState() {
        if (!pending.isEmpty() && "running".equals(status)) {
            return "awaiting_decision";
        }
        return status;
    }

    /** Emits game.stateChanged (throttled unless forced) and returns the revision sent. */
    private synchronized long emitState(final boolean force) {
        final long now = System.nanoTime();
        if (!force && now - lastStateEmitNanos < 100_000_000L) {
            return revision.get();
        }
        lastStateEmitNanos = now;
        final long rev = revision.incrementAndGet();
        try {
            final JsonObject params = new JsonObject();
            params.addProperty("gameId", id);
            params.add("state", StateProjector.project(game.getView(), id, rev, statusForState(), currentPerspective()));
            rpc.notify("game.stateChanged", params);
        } catch (final RuntimeException e) {
            System.err.println("[bridge] state projection failed: " + e);
        }
        return rev;
    }

    // ------------------------------------------------------------------ decisions

    PendingDecision newDecision(final String playerId, final String kind, final PendingDecision.Type type,
                                final BridgeGuiGame gui, final forge.gamemodes.match.input.Input input) {
        return new PendingDecision("d" + decisionCounter.incrementAndGet(), playerId, revision.get(), kind, type, gui, input);
    }

    /** True when this exact prompt (same input, same visible content) is already published. */
    boolean hasPendingInputDecision(final String playerId, final forge.gamemodes.match.input.Input input, final String signature) {
        final PendingDecision d = pending.get(playerId);
        return d != null && d.type == PendingDecision.Type.INPUT && d.input == input && java.util.Objects.equals(d.signature, signature);
    }

    synchronized void publish(final PendingDecision d, final JsonObject request) {
        if (terminated) {
            if (d.type == PendingDecision.Type.DIALOG) {
                final JsonObject c = new JsonObject();
                c.addProperty("cancelled", true);
                d.future.complete(c);
            }
            return;
        }
        if (applyDeferredConcession(d)) {
            return;
        }
        final PendingDecision previous = pending.put(d.playerId, d);
        if (previous != null && previous.type == PendingDecision.Type.INPUT) {
            // superseded (e.g. a nested question during a click); republished when it is current again
            completedDecisionIds.add(previous.decisionId);
        }
        lastDeciderPlayerId = d.playerId;
        final long rev = emitState(true);
        // Bind the decision to the state the client has just been sent.
        d.stateRevision = rev;
        d.request.addProperty("stateRevision", rev);
        rpc.notify("game.decisionRequested", d.request);
    }

    public JsonObject submit(final JsonObject response) throws RpcException {
        if (!response.has("decisionId")) {
            throw RpcException.invalidParams("decisionId is required");
        }
        final String decisionId = response.get("decisionId").getAsString();
        PendingDecision d = null;
        for (final PendingDecision p : pending.values()) {
            if (p.decisionId.equals(decisionId)) {
                d = p;
            }
        }
        if (d == null) {
            final boolean known = completedDecisionIds.contains(decisionId);
            throw new RpcException(RpcException.STALE_DECISION, known
                    ? "Decision " + decisionId + " was already answered or superseded"
                    : "Decision " + decisionId + " is not pending");
        }
        if (response.has("playerId") && !response.get("playerId").isJsonNull()
                && !d.playerId.equals(response.get("playerId").getAsString())) {
            throw new RpcException(RpcException.INVALID_DECISION, "Decision " + decisionId + " belongs to " + d.playerId);
        }
        if (!response.has("stateRevision") || response.get("stateRevision").getAsLong() != d.stateRevision) {
            throw new RpcException(RpcException.STALE_DECISION, "stateRevision does not match the decision ("
                    + d.stateRevision + ")");
        }
        final boolean cancel = response.has("cancelled") && response.get("cancelled").getAsBoolean();
        if (cancel && !d.cancellable) {
            throw new RpcException(RpcException.INVALID_DECISION, "This decision cannot be cancelled");
        }
        final List<String> ids = new ArrayList<>();
        if (response.has("selectedOptionIds") && response.get("selectedOptionIds").isJsonArray()) {
            for (final JsonElement e : response.getAsJsonArray("selectedOptionIds")) {
                ids.add(e.getAsString());
            }
        }
        if (!cancel) {
            validate(d, response, ids);
        }
        if (!pending.remove(d.playerId, d)) {
            throw new RpcException(RpcException.STALE_DECISION, "Decision " + decisionId + " was already answered");
        }
        completedDecisionIds.add(d.decisionId);
        if (d.type == PendingDecision.Type.DIALOG) {
            d.future.complete(response);
        } else {
            final PendingDecision input = d;
            edt.execute(() -> applyInput(input, ids));
        }
        final JsonObject ack = new JsonObject();
        ack.addProperty("accepted", true);
        ack.addProperty("decisionId", decisionId);
        return ack;
    }

    /** Checks the answer against the constraints Forge attached to the question. */
    private void validate(final PendingDecision d, final JsonObject r, final List<String> ids) throws RpcException {
        if (d.type == PendingDecision.Type.INPUT) {
            if (ids.isEmpty()) {
                throw new RpcException(RpcException.INVALID_DECISION, "selectedOptionIds must contain at least one action");
            }
            final PlayerView owner = d.gui.owner();
            for (final String id : ids) {
                if (d.options.containsKey(id)) {
                    if (isDisabled(d, id)) {
                        throw new RpcException(RpcException.INVALID_DECISION, "Option " + id + " is disabled");
                    }
                    continue;
                }
                if (d.acceptsAnyVisibleCard && id.startsWith("card:c")) {
                    final Card c = cardById(id.substring("card:c".length()));
                    if (c != null && c.getView().canBeShownTo(owner)) {
                        continue;
                    }
                }
                throw new RpcException(RpcException.INVALID_DECISION, "Unknown option " + id);
            }
            return;
        }
        switch (d.kind) {
            case "choose_number" -> {
                if (!r.has("numberValue") || r.get("numberValue").isJsonNull()) {
                    throw new RpcException(RpcException.INVALID_DECISION, "numberValue is required");
                }
                final int v = r.get("numberValue").getAsInt();
                if ((d.minValue != null && v < d.minValue) || (d.maxValue != null && v > d.maxValue)) {
                    throw new RpcException(RpcException.INVALID_DECISION, "numberValue out of range");
                }
                return;
            }
            case "input_text" -> {
                if (!r.has("textValue") || !r.get("textValue").isJsonPrimitive()) {
                    throw new RpcException(RpcException.INVALID_DECISION, "textValue is required");
                }
                return;
            }
            case "confirm" -> {
                if (r.has("confirmed") && r.get("confirmed").isJsonPrimitive()) {
                    return;
                }
            }
            default -> { }
        }
        if (d.assignAmount != null && !r.has("assignments") && !d.assignChoiceIds.isEmpty()) {
            // Combat damage: Forge's recommendation or "assign another first" instead of numbers.
            if (ids.size() == 1 && d.assignChoiceIds.contains(ids.get(0))) {
                return;
            }
        }
        if (d.assignAmount != null) {
            if (!r.has("assignments") || !r.get("assignments").isJsonObject()) {
                throw new RpcException(RpcException.INVALID_DECISION, "assignments {optionId: amount} is required");
            }
            int sum = 0;
            for (final Map.Entry<String, JsonElement> e : r.getAsJsonObject("assignments").entrySet()) {
                if (!d.options.containsKey(e.getKey())) {
                    throw new RpcException(RpcException.INVALID_DECISION, "Unknown option " + e.getKey());
                }
                final int v = e.getValue().getAsInt();
                if (v < (d.assignAtLeastOne ? 1 : 0)) {
                    throw new RpcException(RpcException.INVALID_DECISION, "Each assignment must be at least "
                            + (d.assignAtLeastOne ? 1 : 0));
                }
                sum += v;
            }
            if (sum != d.assignAmount) {
                throw new RpcException(RpcException.INVALID_DECISION, "Assignments must total " + d.assignAmount);
            }
            if (d.assignTargets != null) {
                checkCombatOrder(d, r.getAsJsonObject("assignments"));
            }
            return;
        }
        final Set<String> seen = new HashSet<>();
        for (final String id : ids) {
            if (!d.options.containsKey(id)) {
                throw new RpcException(RpcException.INVALID_DECISION, "Unknown option " + id);
            }
            if (isDisabled(d, id)) {
                throw new RpcException(RpcException.INVALID_DECISION, "Option " + id + " is disabled");
            }
            if (!seen.add(id)) {
                throw new RpcException(RpcException.INVALID_DECISION, "Duplicate option " + id);
            }
        }
        if (ids.size() < d.minSelections || ids.size() > d.maxSelections) {
            throw new RpcException(RpcException.INVALID_DECISION, "Select between " + d.minSelections + " and "
                    + d.maxSelections + " options");
        }
    }

    /**
     * The order Forge's own assignment dialog enforces (VAssignCombatDamage): with a binding order,
     * a blocker gets damage only after every earlier blocker has lethal damage; the defender (trample)
     * only after every blocker has lethal, unless the attacker may divide its damage as it chooses.
     * Lethal amounts are Forge's (deathtouch counts 1).
     */
    static void checkCombatOrder(final PendingDecision d, final JsonObject assignments) throws RpcException {
        boolean earlierShort = false;
        String shortName = null;
        for (final String id : d.assignTargets) {
            final int v = assignments.has(id) ? assignments.get(id).getAsInt() : 0;
            final boolean isDefender = "defender".equals(id);
            if (v > 0 && earlierShort && (isDefender ? d.assignDefenderNeedsLethal : d.assignOrdered)) {
                throw new RpcException(RpcException.INVALID_DECISION, (isDefender ? "Damage can go to the defender" : "Damage can go to "
                        + labelOf(d, id)) + " only after " + shortName + " has lethal damage ("
                        + d.assignLethal.get(firstShort(d, assignments)) + ")");
            }
            if (!isDefender && v < d.assignLethal.getOrDefault(id, 0) && !earlierShort) {
                earlierShort = true;
                shortName = labelOf(d, id);
            }
        }
        for (final String id : assignments.keySet()) {
            if (!d.assignTargets.contains(id)) {
                throw new RpcException(RpcException.INVALID_DECISION, "Option " + id + " cannot receive damage");
            }
        }
    }

    private static String firstShort(final PendingDecision d, final JsonObject a) {
        for (final String id : d.assignTargets) {
            if (!"defender".equals(id) && (a.has(id) ? a.get(id).getAsInt() : 0) < d.assignLethal.getOrDefault(id, 0)) {
                return id;
            }
        }
        return null;
    }

    private static String labelOf(final PendingDecision d, final String id) {
        final Object o = d.options.get(id);
        return o instanceof forge.game.card.CardView cv ? cv.getCurrentState().getName() : id;
    }

    private static boolean isDisabled(final PendingDecision d, final String id) {
        for (final JsonElement e : d.request.getAsJsonArray("options")) {
            final JsonObject o = e.getAsJsonObject();
            if (id.equals(o.get("id").getAsString())) {
                return o.has("disabled") && o.get("disabled").getAsBoolean();
            }
        }
        return false;
    }

    private Card cardById(final String numericId) {
        try {
            return game.findById(Integer.parseInt(numericId));
        } catch (final NumberFormatException e) {
            return null;
        }
    }

    /** Replays an answered prompt into Forge as clicks, on forge-edt. Forge validates each one. */
    private void applyInput(final PendingDecision d, final List<String> ids) {
        final PlayerControllerHuman pc = d.gui.controller();
        d.gui.consumeRejected();
        d.gui.consumeLastMessage();
        for (final String id : ids) {
            if (terminated || pc.getInputQueue().getInput() != d.input) {
                break; // the prompt finished; later clicks would land on a different prompt
            }
            final Object target = d.options.get(id);
            if (id.equals("button:ok")) {
                pc.selectButtonOk();
            } else if (id.equals("button:cancel")) {
                pc.selectButtonCancel();
            } else if (id.startsWith("card:c")) {
                final CardView cv = target instanceof CardView v ? v : viewOf(cardById(id.substring("card:c".length())));
                if (cv != null) {
                    pc.selectCard(cv, null, null);
                }
            } else if (id.startsWith("player:") && target instanceof PlayerView pv) {
                pc.selectPlayer(pv, null);
            } else if (id.startsWith("stack:") && target instanceof StackItemView si) {
                pc.selectStackItem(si);
            } else if (id.startsWith("mana:") && target instanceof Byte atom) {
                pc.useMana(atom);
            }
        }
        final boolean rejected = d.gui.consumeRejected();
        final String message = d.gui.consumeLastMessage();
        String reason = null;
        if (rejected || message != null) {
            reason = message != null ? message : "Forge rejected the action";
            final JsonObject n = new JsonObject();
            n.addProperty("gameId", id);
            n.addProperty("decisionId", d.decisionId);
            n.addProperty("playerId", d.playerId);
            n.addProperty("reason", reason);
            rpc.notify("game.decisionRejected", n);
        }
        // If the same prompt is still open (or an outer one resurfaced), publish it again once the
        // prompt refresh Forge just queued has run.
        final String r = reason;
        edt.execute(() -> d.gui.publishInputDecision(r));
    }

    private static CardView viewOf(final Card c) {
        return c == null ? null : c.getView();
    }

    private BridgeGuiGame guiFor(final String playerId) {
        for (final BridgeGuiGame g : guis) {
            if (g != null && playerId.equals(g.playerId())) {
                return g;
            }
        }
        return null;
    }

    public void setPriorityStops(final String playerId, final JsonObject params) throws RpcException {
        final BridgeGuiGame gui = guiFor(playerId);
        if (gui == null) {
            throw new RpcException(RpcException.NOT_FOUND, "No human seat " + playerId);
        }
        gui.setStops(phases(params.getAsJsonArray("ownTurn")), phases(params.getAsJsonArray("opponentTurn")));
    }

    private static Set<PhaseType> phases(final JsonArray arr) throws RpcException {
        final Set<PhaseType> out = EnumSet.noneOf(PhaseType.class);
        if (arr == null) {
            return out;
        }
        for (final JsonElement e : arr) {
            try {
                out.add(PhaseType.valueOf(e.getAsString()));
            } catch (final IllegalArgumentException ex) {
                throw RpcException.invalidParams("Unknown phase " + e.getAsString());
            }
        }
        return out;
    }

    // ------------------------------------------------------------------ notifications

    void notifyMessage(final String playerId, final String title, final String message, final String level) {
        final JsonObject n = new JsonObject();
        n.addProperty("gameId", id);
        n.addProperty("playerId", playerId);
        n.addProperty("title", title);
        n.addProperty("message", message);
        n.addProperty("level", level);
        rpc.notify("game.message", n);
    }

    <T> void notifyReveal(final String playerId, final String message, final List<String> labels, final List<T> items) {
        final JsonObject n = new JsonObject();
        n.addProperty("gameId", id);
        n.addProperty("playerId", playerId);
        n.addProperty("message", message);
        final JsonArray arr = new JsonArray();
        labels.forEach(arr::add);
        n.add("items", arr);
        final JsonArray cards = new JsonArray();
        for (final T t : items) {
            if (t instanceof CardView c) {
                cards.add(StateProjector.cardId(c));
            }
        }
        n.add("cardInstanceIds", cards);
        rpc.notify("game.reveal", n);
    }

    // ------------------------------------------------------------------ spectator playback

    public void setPlayback(final JsonObject p) {
        synchronized (playbackLock) {
            if (p.has("paused")) {
                paused = p.get("paused").getAsBoolean();
            }
            if (p.has("delayMs")) {
                delayMs = Math.max(0, Math.min(10_000, p.get("delayMs").getAsInt()));
            }
            if (p.has("step") && p.get("step").getAsBoolean()) {
                stepsAllowed++;
            }
            playbackLock.notifyAll();
        }
    }

    public JsonObject playbackJson() {
        final JsonObject o = new JsonObject();
        o.addProperty("paused", paused);
        o.addProperty("delayMs", delayMs);
        return o;
    }

    private boolean isSpectated() {
        return guis.stream().allMatch(g -> g == null);
    }

    /** Called on the game thread after a visible event: the game simply waits here. */
    private void pace() {
        if (!isSpectated() || terminated) {
            return;
        }
        final int d = delayMs;
        if (d > 0) {
            try {
                Thread.sleep(d);
            } catch (final InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
        synchronized (playbackLock) {
            while (paused && !terminated) {
                if (stepsAllowed > 0) {
                    stepsAllowed--;
                    return;
                }
                try {
                    playbackLock.wait(250);
                } catch (final InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
        }
    }

    /** Receives Forge's events synchronously on the game thread. */
    private final class Listener {
        @Subscribe
        public void receive(final GameEvent ev) {
            if (ev instanceof GameEventGameOutcome) {
                // what FControlGameEventHandler does for Forge's own GUIs: free threads waiting on inputs
                for (final BridgeGuiGame g : guis) {
                    if (g != null) {
                        g.controller().getInputQueue().onGameOver(true);
                    }
                }
            }
            final JsonObject mapped;
            try {
                mapped = EventMapper.map(ev, game.getView(), currentPerspective());
            } catch (final RuntimeException e) {
                System.err.println("[bridge] could not map " + ev.getClass().getSimpleName() + ": " + e);
                return;
            }
            if (mapped == null) {
                return;
            }
            mapped.addProperty("gameId", id);
            mapped.addProperty("sequence", eventSequence.incrementAndGet());
            rpc.notify("game.event", mapped);
            final String type = mapped.get("type").getAsString();
            final boolean milestone = type.equals("turn_started") || type.equals("phase_changed") || type.equals("game_completed");
            emitState(milestone);
            if (!type.equals("permanent_tapped") && !type.equals("library_shuffled")) {
                pace();
            }
        }
    }
}
