package dev.manalab.bridge.engine;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import dev.manalab.bridge.BridgeInfo;
import dev.manalab.bridge.game.GameSession;
import dev.manalab.bridge.protocol.JsonRpcServer;
import dev.manalab.bridge.protocol.RpcException;
import dev.manalab.bridge.sim.SimulationRunner;
import forge.StaticData;
import forge.ai.AiProfileUtil;
import forge.card.CardRules;
import forge.deck.Deck;
import forge.item.PaperCard;

/** Registers and implements the bridge's JSON-RPC methods (spec 5.3). */
public final class BridgeService {
    private static final String[] DECISION_KINDS = {
            "priority", "mulligan", "choose_cards", "choose_targets", "choose_number", "choose_option",
            "choose_attackers", "choose_blockers", "assign_damage", "order_items", "pay_cost", "confirm", "input_text"};

    private final JsonRpcServer rpc;
    private final BridgeInfo info;
    private volatile boolean lazyCards = true;
    private final Map<String, GameSession> games = new LinkedHashMap<>();
    private final Map<String, SimulationRunner> sims = new LinkedHashMap<>();
    private final CatalogExporter catalog = new CatalogExporter();

    public BridgeService(final JsonRpcServer rpc, final BridgeInfo info) {
        this.rpc = rpc;
        this.info = info;
    }

    public void registerHandlers() {
        rpc.register("engine.initialize", this::initialize);
        rpc.register("engine.health", p -> health());
        rpc.register("engine.capabilities", p -> capabilities());
        rpc.register("engine.shutdown", p -> {
            shutdownQuietly();
            new Thread(() -> {
                try {
                    Thread.sleep(50); // let the response flush
                } catch (final InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
                rpc.stop();
            }, "bridge-stop").start();
            return new JsonObject();
        });
        rpc.register("cards.resolve", this::resolveCards);
        rpc.register("cards.catalog", p -> {
            requireInitialized();
            final int offset = p.has("offset") ? p.get("offset").getAsInt() : 0;
            final int limit = p.has("limit") ? Math.max(1, Math.min(5000, p.get("limit").getAsInt())) : 1000;
            return catalog.page(Math.max(0, offset), limit);
        });
        rpc.register("cards.sets", p -> {
            requireInitialized();
            return catalog.sets();
        });
        rpc.register("decks.validate", p -> {
            requireInitialized();
            return DeckLoader.validate(DeckLoader.parse(string(p, "deck")));
        });

        rpc.register("game.create", this::createGame);
        rpc.register("game.start", p -> {
            final GameSession g = game(p);
            ensureIdle(g.id());
            g.start();
            return g.describe();
        });
        rpc.register("game.describe", p -> game(p).describe());
        rpc.register("game.getState", p -> game(p).getState(optString(p, "viewer")));
        rpc.register("game.submitDecision", p -> {
            if (!p.has("response") || !p.get("response").isJsonObject()) {
                throw RpcException.invalidParams("response (DecisionResponse) is required");
            }
            return game(p).submit(p.getAsJsonObject("response"));
        });
        rpc.register("game.setupState", p -> game(p).setupState(string(p, "state")));
        rpc.register("game.concede", p -> {
            game(p).concede(string(p, "playerId"));
            return new JsonObject();
        });
        rpc.register("game.cancel", p -> {
            game(p).cancel();
            return new JsonObject();
        });
        rpc.register("game.setPlayback", p -> {
            final GameSession g = game(p);
            g.setPlayback(p);
            return g.playbackJson();
        });
        rpc.register("game.setPriorityStops", p -> {
            game(p).setPriorityStops(string(p, "playerId"), p);
            return game(p).describe();
        });

        rpc.register("simulation.start", this::startSimulation);
        rpc.register("simulation.cancel", p -> {
            final SimulationRunner r = sim(p);
            r.cancel();
            return r.status();
        });
        rpc.register("simulation.getStatus", p -> sim(p).status());
    }

    // ------------------------------------------------------------------ engine

    private JsonElement initialize(final JsonObject p) throws RpcException {
        String assets = optString(p, "assetsDir");
        if (assets == null) {
            assets = System.getProperty("manalab.forge.assets");
        }
        if (assets == null) {
            assets = System.getenv("MANALAB_FORGE_ASSETS");
        }
        if (assets == null) {
            throw RpcException.invalidParams("assetsDir (the Forge directory containing res/) is required");
        }
        if (p.has("lazyCardScripts")) {
            lazyCards = p.get("lazyCardScripts").getAsBoolean();
        }
        try {
            ForgeRuntime.initialize(assets, lazyCards);
        } catch (final RuntimeException e) {
            e.printStackTrace(System.err);
            throw new RpcException(RpcException.INTERNAL_ERROR, "Forge initialization failed: " + e.getMessage());
        }
        final JsonObject caps = capabilities();
        rpc.notify("engine.ready", caps);
        return caps;
    }

    private JsonObject capabilities() {
        final JsonObject c = new JsonObject();
        c.addProperty("protocolVersion", info.protocolVersion());
        c.addProperty("bridgeVersion", info.bridgeVersion());
        c.addProperty("forgeVersion", info.forgeVersion());
        c.addProperty("forgeCommit", info.forgeCommit());
        c.addProperty("javaVersion", System.getProperty("java.version"));
        c.addProperty("initialized", ForgeRuntime.isInitialized());
        c.addProperty("initMillis", ForgeRuntime.initMillis());
        final JsonObject f = new JsonObject();
        f.addProperty("batchSimulation", true);
        f.addProperty("interactivePlay", true);
        f.addProperty("spectatorMode", true);
        f.addProperty("structuredEvents", true);
        // Forge seeds MyRandom, but AI time budgets and other sources make replays non-deterministic.
        f.addProperty("seededRandomness", false);
        f.addProperty("decisionExplanations", false);
        f.addProperty("gameStateSnapshots", true);
        f.addProperty("cardTelemetry", true);
        f.addProperty("manualDamageAssignment", false);
        f.addProperty("liveUndo", false);
        f.addProperty("cardSearch", false);
        f.addProperty("stateSetup", true);
        // Full catalog export needs an engine started with lazyCardScripts=false.
        f.addProperty("cardCatalog", !lazyCards);
        c.add("features", f);
        final JsonArray kinds = new JsonArray();
        for (final String k : DECISION_KINDS) {
            kinds.add(k);
        }
        c.add("decisionKinds", kinds);
        final JsonArray profiles = new JsonArray();
        if (ForgeRuntime.isInitialized()) {
            for (final String prof : AiProfileUtil.getAvailableProfiles()) {
                profiles.add(prof);
            }
        }
        c.add("aiProfiles", profiles);
        return c;
    }

    private JsonObject health() {
        final JsonObject h = new JsonObject();
        h.addProperty("ready", ForgeRuntime.isInitialized());
        final Runtime rt = Runtime.getRuntime();
        h.addProperty("heapUsedMb", (rt.totalMemory() - rt.freeMemory()) / (1024 * 1024));
        h.addProperty("heapMaxMb", rt.maxMemory() / (1024 * 1024));
        synchronized (this) {
            h.addProperty("activeGames", games.values().stream().filter(g -> !g.isFinished()).count());
            h.addProperty("activeSimulations", sims.values().stream().filter(s -> !s.isFinished()).count());
        }
        return h;
    }

    private JsonElement resolveCards(final JsonObject p) throws RpcException {
        requireInitialized();
        if (!p.has("names") || !p.get("names").isJsonArray()) {
            throw RpcException.invalidParams("names[] is required");
        }
        final JsonArray out = new JsonArray();
        for (final JsonElement e : p.getAsJsonArray("names")) {
            final String name = e.getAsString();
            PaperCard pc = StaticData.instance().getCommonCards().getCard(name);
            if (pc == null) {
                StaticData.instance().attemptToLoadCard(name);
                pc = StaticData.instance().getCommonCards().getCard(name);
            }
            final JsonObject r = new JsonObject();
            r.addProperty("query", name);
            r.addProperty("found", pc != null);
            if (pc != null) {
                final CardRules rules = pc.getRules();
                r.addProperty("forgeName", pc.getName());
                r.addProperty("supported", rules != null && !rules.isUnsupported());
                r.addProperty("defaultSetCode", pc.getEdition());
                if (rules != null) {
                    final forge.card.mana.ManaCost cost = rules.getManaCost();
                    final boolean noCost = cost == null || cost.isNoCost();
                    // Lands and other cards without a mana cost report null (not "no cost").
                    r.addProperty("manaCost", noCost ? null : cost.toString());
                    r.addProperty("manaValue", noCost ? 0 : cost.getCMC());
                    final forge.card.ColorSet cs = rules.getColor();
                    final StringBuilder colors = new StringBuilder();
                    if (cs != null) {
                        if (cs.hasWhite()) colors.append('W');
                        if (cs.hasBlue()) colors.append('U');
                        if (cs.hasBlack()) colors.append('B');
                        if (cs.hasRed()) colors.append('R');
                        if (cs.hasGreen()) colors.append('G');
                    }
                    r.addProperty("colors", colors.toString());
                    r.addProperty("typeLine", rules.getType() == null ? null : rules.getType().toString());
                    r.addProperty("oracleText", rules.getOracleText());
                }
            }
            out.add(r);
        }
        return out;
    }

    // ------------------------------------------------------------------ games

    private JsonElement createGame(final JsonObject p) throws RpcException {
        requireInitialized();
        final String id = p.has("gameId") ? p.get("gameId").getAsString() : "g-" + UUID.randomUUID();
        synchronized (this) {
            if (games.containsKey(id)) {
                throw new RpcException(RpcException.INVALID_PARAMS, "Game id already used: " + id);
            }
        }
        final GameSession g = GameSession.create(id, p, rpc);
        synchronized (this) {
            games.put(id, g);
            trim(games);
        }
        return g.describe();
    }

    private synchronized GameSession game(final JsonObject p) throws RpcException {
        final String id = string(p, "gameId");
        final GameSession g = games.get(id);
        if (g == null) {
            throw new RpcException(RpcException.NOT_FOUND, "Unknown game " + id);
        }
        return g;
    }

    /** One running activity per bridge process: Forge's static state is not isolated between games. */
    private synchronized void ensureIdle(final String exceptGameId) throws RpcException {
        for (final GameSession g : games.values()) {
            if (!g.id().equals(exceptGameId) && !g.isFinished() && !"initializing".equals(g.describe().get("status").getAsString())) {
                throw new RpcException(RpcException.BUSY, "Another game is running in this engine process: " + g.id());
            }
        }
        for (final SimulationRunner s : sims.values()) {
            if (!s.isFinished()) {
                throw new RpcException(RpcException.BUSY, "A simulation is running in this engine process");
            }
        }
    }

    // ------------------------------------------------------------------ simulations

    private JsonElement startSimulation(final JsonObject p) throws RpcException {
        requireInitialized();
        ensureIdle(null);
        final String id = p.has("simulationId") ? p.get("simulationId").getAsString() : "s-" + UUID.randomUUID();
        if (!p.has("decks") || !p.get("decks").isJsonArray() || p.getAsJsonArray("decks").size() != 2) {
            throw RpcException.invalidParams("decks must contain exactly two {id, deck} entries");
        }
        final List<SimulationRunner.SeatConfig> seats = new ArrayList<>();
        final JsonArray aiProfiles = p.has("aiProfiles") && p.get("aiProfiles").isJsonArray() ? p.getAsJsonArray("aiProfiles") : null;
        int i = 0;
        for (final JsonElement e : p.getAsJsonArray("decks")) {
            final JsonObject d = e.getAsJsonObject();
            final Deck deck = DeckLoader.parse(string(d, "deck"));
            final JsonObject report = DeckLoader.validate(deck);
            if (report.getAsJsonArray("unsupportedCards").size() > 0) {
                throw new RpcException(RpcException.DECK_INVALID, "Deck contains cards Forge does not implement", report);
            }
            final String profile = aiProfiles != null && aiProfiles.size() > i && !aiProfiles.get(i).isJsonNull()
                    ? aiProfiles.get(i).getAsString() : null;
            if (profile != null && !profile.isBlank() && !AiProfileUtil.getAvailableProfiles().contains(profile)) {
                throw RpcException.invalidParams("Unknown AI profile " + profile);
            }
            seats.add(new SimulationRunner.SeatConfig(d.has("id") ? d.get("id").getAsString() : "deck" + i, deck, profile));
            i++;
        }
        final int games = p.has("games") ? p.get("games").getAsInt() : 1;
        if (games < 1 || games > 100_000) {
            throw RpcException.invalidParams("games must be between 1 and 100000");
        }
        final String starting = p.has("startingPlayer") ? p.get("startingPlayer").getAsString() : "alternating";
        if (!starting.equals("alternating") && !starting.equals("random")) {
            throw RpcException.invalidParams("startingPlayer must be 'alternating' or 'random'");
        }
        final SimulationRunner.Config cfg = new SimulationRunner.Config(
                id, seats, games,
                p.has("gameIndexOffset") ? p.get("gameIndexOffset").getAsInt() : 0,
                starting,
                p.has("baseSeed") && !p.get("baseSeed").isJsonNull() ? p.get("baseSeed").getAsLong() : null,
                p.has("maxTurns") && !p.get("maxTurns").isJsonNull() ? p.get("maxTurns").getAsInt() : null,
                p.has("gameTimeoutMs") ? p.get("gameTimeoutMs").getAsLong() : 120_000L,
                !p.has("cardTelemetry") || p.get("cardTelemetry").getAsBoolean(),
                recordGames(p));
        final SimulationRunner runner = new SimulationRunner(cfg, rpc);
        synchronized (this) {
            sims.put(id, runner);
            trim(sims);
        }
        final Thread t = new Thread(runner, "sim-" + id);
        t.setDaemon(true);
        t.start();
        return runner.status();
    }

    private synchronized SimulationRunner sim(final JsonObject p) throws RpcException {
        final String id = string(p, "simulationId");
        final SimulationRunner r = sims.get(id);
        if (r == null) {
            throw new RpcException(RpcException.NOT_FOUND, "Unknown simulation " + id);
        }
        return r;
    }

    // ------------------------------------------------------------------ helpers

    public void shutdownQuietly() {
        try {
            final List<GameSession> gs;
            final List<SimulationRunner> ss;
            synchronized (this) {
                gs = new ArrayList<>(games.values());
                ss = new ArrayList<>(sims.values());
            }
            gs.forEach(GameSession::cancel);
            ss.forEach(SimulationRunner::cancel);
        } catch (final RuntimeException e) {
            System.err.println("[bridge] shutdown: " + e);
        }
    }

    private static <V> void trim(final Map<String, V> m) {
        while (m.size() > 16) {
            final String first = m.keySet().iterator().next();
            m.remove(first);
        }
    }

    private static void requireInitialized() throws RpcException {
        if (!ForgeRuntime.isInitialized()) {
            throw new RpcException(RpcException.NOT_INITIALIZED, "Call engine.initialize first");
        }
    }

    private static String string(final JsonObject p, final String key) throws RpcException {
        if (!p.has(key) || !p.get(key).isJsonPrimitive()) {
            throw RpcException.invalidParams(key + " is required");
        }
        return p.get(key).getAsString();
    }

    private static String optString(final JsonObject p, final String key) {
        return p.has(key) && p.get(key).isJsonPrimitive() ? p.get(key).getAsString() : null;
    }

    /** Game indices whose full event log should be recorded (recordGameIndices). */
    private static java.util.Set<Integer> recordGames(final JsonObject p) {
        final java.util.Set<Integer> out = new java.util.HashSet<>();
        if (p.has("recordGameIndices") && p.get("recordGameIndices").isJsonArray()) {
            for (final com.google.gson.JsonElement e : p.getAsJsonArray("recordGameIndices")) {
                out.add(e.getAsInt());
            }
        }
        return out;
    }
}
