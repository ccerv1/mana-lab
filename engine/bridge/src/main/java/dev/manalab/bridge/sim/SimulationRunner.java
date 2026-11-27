package dev.manalab.bridge.sim;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import com.google.common.eventbus.Subscribe;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import dev.manalab.bridge.engine.BridgeAiPlayer;
import dev.manalab.bridge.protocol.JsonRpcServer;
import forge.LobbyPlayer;
import forge.deck.Deck;
import forge.game.Game;
import forge.game.GameEndReason;
import forge.game.GameOutcome;
import forge.game.GameRules;
import forge.game.GameType;
import forge.game.Match;
import forge.game.card.Card;
import forge.game.event.GameEvent;
import forge.game.event.GameEventCardChangeZone;
import forge.game.event.GameEventCardDamaged;
import forge.game.event.GameEventLandPlayed;
import forge.game.event.GameEventPlayerDamaged;
import forge.game.event.GameEventSpellResolved;
import forge.game.event.GameEventMulligan;
import forge.game.event.GameEventSpellAbilityCast;
import forge.game.event.GameEventTurnBegan;
import forge.game.player.Player;
import forge.game.player.PlayerStatistics;
import forge.game.player.RegisteredPlayer;
import forge.game.zone.ZoneType;
import forge.util.MyRandom;

/**
 * Runs a batch of AI-versus-AI games between two decks and reports one structured result per game.
 *
 * <p>Differences from Forge's {@code sim} command, all deliberate:</p>
 * <ul>
 *   <li>Each game uses a fresh {@link Match}. Inside one match Forge lets the previous game's
 *       loser choose to play first, which correlates the starting seat with the previous result.</li>
 *   <li>The starting seat follows the experiment policy (alternating or random).</li>
 *   <li>A game that exceeds its time budget is reported as {@code timeout}, not as a draw, and a
 *       game cut off by the turn limit is reported as {@code turn_limit}.</li>
 *   <li>Engine exceptions are reported as {@code error} for the game rather than aborting the batch.</li>
 * </ul>
 */
public final class SimulationRunner implements Runnable {

    public record SeatConfig(String deckId, Deck deck, String aiProfile) {}

    public record Config(String simulationId, List<SeatConfig> seats, int games, int gameIndexOffset,
                         String startingPlayer, Long baseSeed, Integer maxTurns, long gameTimeoutMs,
                         boolean cardTelemetry, java.util.Set<Integer> recordGames) {}

    private final Config config;
    private final JsonRpcServer rpc;
    private final AtomicBoolean cancelled = new AtomicBoolean(false);
    private final AtomicInteger completed = new AtomicInteger();
    private final AtomicReference<String> status = new AtomicReference<>("pending");
    private final AtomicReference<Game> currentGame = new AtomicReference<>();
    private final int[] wins = new int[2];
    private final Map<String, Integer> outcomeCounts = new HashMap<>();
    private volatile boolean workerHealthy = true;
    private final ExecutorService gameThread = Executors.newSingleThreadExecutor(r -> {
        final Thread t = new Thread(r, "Game-sim"); // Forge's game-thread naming (ThreadUtil.isGameThread)
        t.setDaemon(true);
        return t;
    });

    public SimulationRunner(final Config config, final JsonRpcServer rpc) {
        this.config = config;
        this.rpc = rpc;
    }

    public void cancel() {
        cancelled.set(true);
        final Game g = currentGame.get();
        if (g != null && !g.isGameOver()) {
            g.setGameOver(GameEndReason.Draw);
        }
    }

    public boolean isFinished() {
        final String s = status.get();
        return "completed".equals(s) || "cancelled".equals(s) || "failed".equals(s);
    }

    public synchronized JsonObject status() {
        final JsonObject o = new JsonObject();
        o.addProperty("simulationId", config.simulationId());
        o.addProperty("status", status.get());
        o.addProperty("completedGames", completed.get());
        o.addProperty("totalGames", config.games());
        final JsonArray w = new JsonArray();
        w.add(wins[0]);
        w.add(wins[1]);
        o.add("winsBySeat", w);
        final JsonObject oc = new JsonObject();
        outcomeCounts.forEach(oc::addProperty);
        o.add("outcomes", oc);
        o.addProperty("workerHealthy", workerHealthy);
        return o;
    }

    @Override
    public void run() {
        status.set("running");
        final Random seatRandom = config.baseSeed() != null ? new Random(config.baseSeed() ^ 0x5eedL) : new Random();
        try {
            for (int i = 0; i < config.games() && !cancelled.get(); i++) {
                final int gameIndex = config.gameIndexOffset() + i;
                final int startingSeat = "alternating".equals(config.startingPlayer())
                        ? gameIndex % 2
                        : seatRandom.nextInt(2);
                final Long seed = config.baseSeed() == null ? null : config.baseSeed() + gameIndex;
                final JsonObject result = playOne(gameIndex, startingSeat, seed);
                synchronized (this) {
                    final String outcome = result.get("outcome").getAsString();
                    outcomeCounts.merge(outcome, 1, Integer::sum);
                    if ("win".equals(outcome)) {
                        wins[result.get("winnerSeat").getAsInt()]++;
                    }
                }
                completed.incrementAndGet();
                rpc.notify("simulation.gameCompleted", result);
                rpc.notify("simulation.progress", status());
                if (!workerHealthy) {
                    // A game thread is stuck inside Forge; the process must be replaced.
                    break;
                }
            }
            status.set(cancelled.get() ? "cancelled" : (workerHealthy ? "completed" : "failed"));
        } catch (final RuntimeException | Error e) {
            e.printStackTrace(System.err);
            status.set("failed");
        } finally {
            final JsonObject done = status();
            rpc.notify("simulation.completed", done);
            gameThread.shutdownNow();
        }
    }

    private JsonObject playOne(final int gameIndex, final int startingSeat, final Long seed) {
        if (seed != null) {
            MyRandom.setRandom(new Random(seed));
        }

        final List<RegisteredPlayer> registered = new ArrayList<>();
        final List<LobbyPlayer> lobby = new ArrayList<>();
        final AtomicReference<Game> gameRef = new AtomicReference<>();
        for (int seat = 0; seat < 2; seat++) {
            final SeatConfig sc = config.seats().get(seat);
            final BridgeAiPlayer ai = new BridgeAiPlayer("Seat" + (seat + 1) + "-" + sc.deck().getName(), sc.aiProfile(),
                    g -> g.getPlayers().get(startingSeat));
            final RegisteredPlayer rp = new RegisteredPlayer(sc.deck());
            rp.setPlayer(ai);
            registered.add(rp);
            lobby.add(ai);
        }

        final GameRules rules = new GameRules(GameType.Constructed);
        rules.setGamesPerMatch(1);
        final Match match = new Match(rules, registered, "ManaLab-" + config.simulationId());
        final Game game = match.createGame();
        // Forge removes a player from game.getPlayers() once they lose; keep the seating.
        final List<Player> seated = new ArrayList<>(game.getPlayers());
        gameRef.set(game);
        currentGame.set(game);
        game.setNoGUIUser();

        final GameTelemetry telemetry = new GameTelemetry(game, seated, config.maxTurns(), config.cardTelemetry());
        game.subscribeToEvents(telemetry);
        final GameRecorder recorder = config.recordGames().contains(gameIndex)
                ? new GameRecorder(game, config.simulationId() + ":" + gameIndex) : null;
        if (recorder != null) {
            game.subscribeToEvents(recorder);
        }

        final long start = System.nanoTime();
        String outcome;
        String error = null;
        final Future<?> f = gameThread.submit(() -> match.startGame(game));
        try {
            f.get(config.gameTimeoutMs(), TimeUnit.MILLISECONDS);
            outcome = null; // decided below from Forge's outcome
        } catch (final TimeoutException e) {
            outcome = "timeout";
            game.setGameOver(GameEndReason.Draw);
            f.cancel(true);
            if (!awaitIdle()) {
                workerHealthy = false;
                error = "Game thread did not stop after timeout";
            }
        } catch (final ExecutionException e) {
            outcome = "error";
            final Throwable cause = e.getCause() == null ? e : e.getCause();
            error = cause.getClass().getSimpleName() + ": " + cause.getMessage();
            System.err.println("[bridge] game " + gameIndex + " failed");
            cause.printStackTrace(System.err);
            if (!game.isGameOver()) {
                game.setGameOver(GameEndReason.Draw);
            }
        } catch (final InterruptedException e) {
            Thread.currentThread().interrupt();
            outcome = "cancelled";
        }
        final long durationMs = (System.nanoTime() - start) / 1_000_000L;
        currentGame.set(null);

        telemetry.finish();
        final GameOutcome go = game.getOutcome();
        Integer winnerSeat = null;
        if (outcome == null) {
            if (cancelled.get()) {
                outcome = "cancelled";
            } else if (telemetry.turnLimitReached()) {
                outcome = "turn_limit";
            } else if (go == null) {
                outcome = "error";
                error = "Forge reported no outcome";
            } else if (go.isDraw()) {
                outcome = "draw";
            } else {
                final LobbyPlayer winner = go.getWinningLobbyPlayer();
                winnerSeat = lobby.indexOf(winner);
                outcome = winnerSeat >= 0 ? "win" : "error";
                if (winnerSeat < 0) {
                    winnerSeat = null;
                    error = "Winner not recognised";
                }
            }
        }

        final JsonObject r = new JsonObject();
        r.addProperty("simulationId", config.simulationId());
        r.addProperty("gameIndex", gameIndex);
        r.addProperty("seed", seed == null ? null : Long.toString(seed));
        r.addProperty("outcome", outcome);
        r.addProperty("winnerSeat", winnerSeat);
        r.addProperty("winnerDeckId", winnerSeat == null ? null : config.seats().get(winnerSeat).deckId());
        final Player starter = game.getStartingPlayer();
        r.addProperty("startingSeat", starter == null ? startingSeat : seated.indexOf(starter));
        r.addProperty("turns", go != null ? go.getLastTurnNumber() : game.getPhaseHandler().getTurn());
        r.addProperty("durationMs", durationMs);
        r.addProperty("winCondition", go != null && go.getWinCondition() != null ? go.getWinCondition().name() : null);
        r.addProperty("error", error);
        if (recorder != null) {
            r.add("log", recorder.toJson());
        }

        final JsonArray players = new JsonArray();
        for (int seat = 0; seat < 2; seat++) {
            final RegisteredPlayer rp = registered.get(seat);
            final JsonObject p = new JsonObject();
            p.addProperty("seat", seat);
            p.addProperty("deckId", config.seats().get(seat).deckId());
            final Player inGame = seated.get(seat);
            p.addProperty("finalLife", inGame == null ? null : inGame.getLife());
            p.addProperty("poison", inGame == null ? null : inGame.getPoisonCounters());
            PlayerStatistics stats = null;
            if (go != null) {
                for (final Map.Entry<RegisteredPlayer, PlayerStatistics> e : go) {
                    if (e.getKey() == rp) {
                        stats = e.getValue();
                    }
                }
            }
            p.addProperty("mulligans", stats != null ? stats.getMulliganCount() : telemetry.mulligans(seat));
            p.addProperty("lossReason", stats != null && stats.getOutcome() != null && stats.getOutcome().lossState != null
                    ? stats.getOutcome().lossState.name() : null);
            if (config.cardTelemetry()) {
                p.add("cards", telemetry.cardStats(seat));
            }
            players.add(p);
        }
        r.add("players", players);
        return r;
    }

    /**
     * Full log of one recorded game (spec 9.5: full logs for selected simulation games): Forge's
     * events, normalized as for interactive games, and a board snapshot at every step. Both hands
     * are visible: these are AI-versus-AI games recorded for analysis. Runs on the game thread.
     */
    static final class GameRecorder {
        private static final int MAX_EVENTS = 20_000;
        private static final int MAX_SNAPSHOTS = 2_000;
        private final forge.game.Game game;
        private final String gameId;
        private final dev.manalab.bridge.game.StateProjector.Perspective who = dev.manalab.bridge.game.StateProjector.Perspective.spectator(true);
        private final JsonArray events = new JsonArray();
        private final JsonArray snapshots = new JsonArray();
        private long sequence;
        private boolean truncated;

        GameRecorder(final forge.game.Game game, final String gameId) {
            this.game = game;
            this.gameId = gameId;
        }

        @com.google.common.eventbus.Subscribe
        public void receive(final forge.game.event.GameEvent ev) {
            if (events.size() >= MAX_EVENTS) {
                truncated = true;
                return;
            }
            final JsonObject m;
            try {
                m = dev.manalab.bridge.game.EventMapper.map(ev, game.getView(), who);
            } catch (final RuntimeException e) {
                return;
            }
            if (m == null) {
                return;
            }
            m.addProperty("gameId", gameId);
            m.addProperty("sequence", ++sequence);
            events.add(m);
            final String type = m.get("type").getAsString();
            if ((type.equals("phase_changed") || type.equals("game_completed")) && snapshots.size() < MAX_SNAPSHOTS) {
                try {
                    final JsonObject snap = new JsonObject();
                    snap.addProperty("afterSequence", sequence);
                    snap.add("state", dev.manalab.bridge.game.StateProjector.project(game.getView(), gameId, sequence,
                            type.equals("game_completed") ? "completed" : "running", who));
                    snapshots.add(snap);
                } catch (final RuntimeException e) {
                    // a missing snapshot only makes the replay coarser
                }
            }
        }

        JsonObject toJson() {
            final JsonObject o = new JsonObject();
            o.add("events", events);
            o.add("snapshots", snapshots);
            o.addProperty("truncated", truncated);
            return o;
        }
    }

    /** After a timeout, waits briefly for the game thread to unwind. */
    private boolean awaitIdle() {
        final Future<?> probe = gameThread.submit(() -> { });
        try {
            probe.get(10, TimeUnit.SECONDS);
            return true;
        } catch (final InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        } catch (final ExecutionException | TimeoutException e) {
            return false;
        }
    }

    /**
     * Observes Forge's own game events. It counts what happened; it never decides anything.
     * Guava's EventBus delivers synchronously on the game thread.
     */
    static final class GameTelemetry {
        private final Game game;
        private final List<Player> seated;
        private final Integer maxTurns;
        private final boolean cards;
        private volatile boolean turnLimitReached;
        private boolean started;
        private final int[] mulligans = new int[2];
        private final List<Map<String, int[]>> perSeat = List.of(new HashMap<>(), new HashMap<>());
        // int[]{drawn, inOpeningHand, cast, landsPlayed, resolved, castTurnSum, damageToPlayers,
        //       damageToCreatures, unusedAtEnd}
        private static final int DRAWN = 0, OPENING = 1, CAST = 2, LANDS = 3, RESOLVED = 4, CAST_TURNS = 5,
                DMG_PLAYERS = 6, DMG_CREATURES = 7, UNUSED = 8, SLOTS = 9;
        /** Spells cast and not yet resolved or removed, by spell ability id: seat and card name. */
        private final Map<Integer, java.util.ArrayDeque<Object[]>> pending = new HashMap<>();

        GameTelemetry(final Game game, final List<Player> seated, final Integer maxTurns, final boolean cards) {
            this.game = game;
            this.seated = seated;
            this.maxTurns = maxTurns;
            this.cards = cards;
        }

        boolean turnLimitReached() {
            return turnLimitReached;
        }

        int mulligans(final int seat) {
            return mulligans[seat];
        }

        private int seatOf(final int playerId) {
            for (int i = 0; i < seated.size(); i++) {
                if (seated.get(i).getId() == playerId) {
                    return i;
                }
            }
            return -1;
        }

        private int[] stat(final int seat, final String name) {
            return perSeat.get(seat).computeIfAbsent(name, k -> new int[SLOTS]);
        }

        /**
         * Conservative attribution (spec 12.2): a source card's damage counts for its owner's deck
         * only while its owner controls it, and only when it hits an opponent or an opponent's
         * creature. Anything else (stolen permanents, self-damage, copies) is not attributed.
         */
        private int attributableSeat(final forge.game.card.CardView source) {
            if (source == null || source.getOwner() == null || source.getController() == null) {
                return -1;
            }
            if (source.getOwner().getId() != source.getController().getId()) {
                return -1;
            }
            return seatOf(source.getOwner().getId());
        }

        /** At game end: copies still in hand. */
        void finish() {
            if (!cards) {
                return;
            }
            for (int seat = 0; seat < seated.size(); seat++) {
                for (final Card c : seated.get(seat).getCardsIn(ZoneType.Hand)) {
                    if (c.getOwner() != null && seatOf(c.getOwner().getId()) == seat) {
                        stat(seat, c.getName())[UNUSED]++;
                    }
                }
            }
        }

        @Subscribe
        public void receive(final GameEvent ev) {
            if (ev instanceof GameEventTurnBegan tb) {
                if (!started) {
                    started = true;
                    if (cards) {
                        for (int seat = 0; seat < seated.size(); seat++) {
                            for (final Card c : seated.get(seat).getCardsIn(ZoneType.Hand)) {
                                final int[] s = stat(seat, c.getName());
                                s[DRAWN]++;
                                s[OPENING]++;
                            }
                        }
                    }
                }
                if (maxTurns != null && tb.turnNumber() > maxTurns && !game.isGameOver()) {
                    turnLimitReached = true;
                    game.setGameOver(GameEndReason.Draw);
                }
            } else if (ev instanceof GameEventMulligan m) {
                final int seat = seatOf(m.player().getId());
                if (seat >= 0) {
                    mulligans[seat]++;
                }
            } else if (cards && started && ev instanceof GameEventCardChangeZone cz) {
                if (cz.from() != null && cz.to() != null && cz.from().zoneType() == ZoneType.Library
                        && cz.to().zoneType() == ZoneType.Hand && cz.card() != null && cz.card().getOwner() != null) {
                    final int seat = seatOf(cz.card().getOwner().getId());
                    if (seat >= 0) {
                        stat(seat, cz.card().getName())[DRAWN]++;
                    }
                }
            } else if (cards && ev instanceof GameEventSpellAbilityCast cast) {
                if (cast.sa() != null && cast.sa().isSpell() && cast.sa().getHostCard() != null
                        && cast.si() != null && cast.si().getActivatingPlayer() != null) {
                    final int seat = seatOf(cast.si().getActivatingPlayer().getId());
                    if (seat >= 0) {
                        final String name = cast.sa().getHostCard().getName();
                        final int[] s = stat(seat, name);
                        s[CAST]++;
                        s[CAST_TURNS] += game.getPhaseHandler().getTurn();
                        pending.computeIfAbsent(cast.sa().getId(), k -> new java.util.ArrayDeque<>()).push(new Object[] {seat, name});
                    }
                }
            } else if (cards && ev instanceof GameEventSpellResolved res) {
                // A cast spell that resolved (did not fizzle). Countered spells never get here.
                final java.util.ArrayDeque<Object[]> q = res.spell() == null ? null : pending.get(res.spell().getId());
                if (q != null && !q.isEmpty()) {
                    final Object[] who = q.pop();
                    if (!res.hasFizzled()) {
                        stat((Integer) who[0], (String) who[1])[RESOLVED]++;
                    }
                }
            } else if (cards && ev instanceof GameEventPlayerDamaged pd) {
                final int seat = attributableSeat(pd.source());
                if (seat >= 0 && pd.target() != null && seatOf(pd.target().getId()) == 1 - seat) {
                    stat(seat, pd.source().getName())[DMG_PLAYERS] += pd.amount();
                }
            } else if (cards && ev instanceof GameEventCardDamaged cd) {
                final int seat = attributableSeat(cd.source());
                if (seat >= 0 && cd.type() != GameEventCardDamaged.DamageType.LoyaltyLoss && cd.card() != null
                        && cd.card().getController() != null && seatOf(cd.card().getController().getId()) == 1 - seat) {
                    stat(seat, cd.source().getName())[DMG_CREATURES] += cd.amount();
                }
            } else if (cards && ev instanceof GameEventLandPlayed lp) {
                if (lp.player() != null && lp.land() != null) {
                    final int seat = seatOf(lp.player().getId());
                    if (seat >= 0) {
                        stat(seat, lp.land().getName())[LANDS]++;
                    }
                }
            }
        }

        JsonObject cardStats(final int seat) {
            final JsonObject o = new JsonObject();
            perSeat.get(seat).forEach((name, s) -> {
                final JsonObject c = new JsonObject();
                c.addProperty("drawn", s[DRAWN]);
                c.addProperty("openingHand", s[OPENING]);
                c.addProperty("cast", s[CAST]);
                c.addProperty("landsPlayed", s[LANDS]);
                c.addProperty("resolved", s[RESOLVED]);
                c.addProperty("castTurnSum", s[CAST_TURNS]);
                c.addProperty("damageToPlayers", s[DMG_PLAYERS]);
                c.addProperty("damageToCreatures", s[DMG_CREATURES]);
                c.addProperty("unusedAtEnd", s[UNUSED]);
                o.add(name, c);
            });
            return o;
        }
    }
}
