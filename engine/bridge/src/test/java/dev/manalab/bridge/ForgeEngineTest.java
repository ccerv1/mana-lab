package dev.manalab.bridge;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import dev.manalab.bridge.engine.DeckLoader;
import dev.manalab.bridge.engine.ForgeRuntime;
import dev.manalab.bridge.game.StateProjector;
import dev.manalab.bridge.protocol.JsonRpcServer;
import dev.manalab.bridge.protocol.RpcException;
import dev.manalab.bridge.sim.SimulationRunner;
import forge.deck.Deck;
import forge.game.phase.PhaseType;

/** Tests that need the real Forge card database (initialized once per JVM). */
class ForgeEngineTest {
    private static Path decks;

    @BeforeAll
    static void initForge() throws IOException {
        final String assets = System.getProperty("manalab.forge.assets");
        assertNotNull(assets, "surefire must pass manalab.forge.assets");
        System.setProperty("user.home", Files.createTempDirectory("manalab-forge-home").toString());
        ForgeRuntime.initialize(assets, true);
        decks = Path.of(assets).resolve("../../../resources/decks").normalize();
    }

    private static String deck(final String name) throws IOException {
        return Files.readString(decks.resolve(name + ".dck"));
    }

    @Test
    void bundledDecksAreValidForForge() throws Exception {
        for (final String name : List.of("blue-tempo", "dark-dreams", "azorius-control", "green-aggro")) {
            final JsonObject report = DeckLoader.validate(DeckLoader.parse(deck(name)));
            assertTrue(report.get("valid").getAsBoolean(), name + ": " + report.get("problems"));
            assertEquals(60, report.get("mainCount").getAsInt(), name);
        }
    }

    @Test
    void unsupportedCardsAndNonDecksAreReported() throws Exception {
        final JsonObject report = DeckLoader.validate(DeckLoader.parse("[metadata]\nName=X\n[Main]\n4 Definitely Not A Card\n56 Island\n"));
        assertFalse(report.get("valid").getAsBoolean());
        assertEquals("Definitely Not A Card", report.getAsJsonArray("unsupportedCards").get(0).getAsString());
        final RpcException e = assertThrows(RpcException.class, () -> DeckLoader.parse("4 Island\n"));
        assertEquals(RpcException.DECK_INVALID, e.getCode());
    }

    @Test
    void simulationReportsEveryGameWithBalancedStarts() throws Exception {
        final Deck a = DeckLoader.parse(deck("green-aggro"));
        final Deck b = DeckLoader.parse(deck("azorius-control"));
        final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        final JsonRpcServer rpc = new JsonRpcServer(new ByteArrayInputStream(new byte[0]), new PrintStream(bytes, true, StandardCharsets.UTF_8));
        final SimulationRunner runner = new SimulationRunner(new SimulationRunner.Config("junit",
                List.of(new SimulationRunner.SeatConfig("a", a, null), new SimulationRunner.SeatConfig("b", b, null)),
                4, 0, "alternating", 99L, 50, 60_000L, true, java.util.Set.of(1)), rpc);
        final Thread t = new Thread(runner);
        t.start();
        t.join(TimeUnit.MINUTES.toMillis(4));
        assertTrue(runner.isFinished());
        final List<JsonObject> games = new ArrayList<>();
        JsonObject completed = null;
        for (final String line : bytes.toString(StandardCharsets.UTF_8).split("\n")) {
            if (line.isBlank()) {
                continue;
            }
            final JsonObject o = JsonParser.parseString(line).getAsJsonObject();
            final String m = o.get("method").getAsString();
            if (m.equals("simulation.gameCompleted")) {
                games.add(o.getAsJsonObject("params"));
            } else if (m.equals("simulation.completed")) {
                completed = o.getAsJsonObject("params");
            }
        }
        assertNotNull(completed);
        assertEquals("completed", completed.get("status").getAsString());
        assertEquals(4, games.size());
        int totalDamage = 0;
        for (int i = 0; i < 4; i++) {
            final JsonObject g = games.get(i);
            assertEquals(i, g.get("gameIndex").getAsInt());
            assertEquals(i % 2, g.get("startingSeat").getAsInt(), "alternating starts");
            assertTrue(List.of("win", "draw", "turn_limit").contains(g.get("outcome").getAsString()), g.toString());
            assertEquals(2, g.getAsJsonArray("players").size());
            assertTrue(g.getAsJsonArray("players").get(0).getAsJsonObject().has("cards"));
            // Per-card telemetry (spec 12.2) stays within its own bounds.
            for (final var pe : g.getAsJsonArray("players")) {
                final JsonObject cards = pe.getAsJsonObject().getAsJsonObject("cards");
                for (final var ce : cards.entrySet()) {
                    final JsonObject c = ce.getValue().getAsJsonObject();
                    final String where = ce.getKey() + " in game " + i;
                    assertTrue(c.get("resolved").getAsInt() <= c.get("cast").getAsInt(), "resolved <= cast: " + where);
                    assertTrue(c.get("castTurnSum").getAsInt() >= c.get("cast").getAsInt(), "cast turns are >= 1: " + where);
                    assertTrue(c.get("damageToPlayers").getAsInt() >= 0 && c.get("damageToCreatures").getAsInt() >= 0, where);
                    assertTrue(c.get("unusedAtEnd").getAsInt() <= c.get("drawn").getAsInt(), "unused <= drawn: " + where);
                }
            }
            totalDamage += sumDamage(g);
            // Only the requested game carries a full log.
            assertEquals(i == 1, g.has("log"), "log only for recorded games");
        }
        // Blue Tempo vs Dark Dreams always deals some attributable damage over four games.
        assertTrue(totalDamage > 0, "some damage attributed to source cards");
        final JsonObject log = games.get(1).getAsJsonObject("log");
        assertTrue(log.getAsJsonArray("events").size() > 20, "events recorded");
        assertTrue(log.getAsJsonArray("snapshots").size() > 5, "snapshots recorded");
        final JsonObject first = log.getAsJsonArray("events").get(0).getAsJsonObject();
        assertEquals(1, first.get("sequence").getAsInt());
        assertEquals("junit:1", first.get("gameId").getAsString());
        final JsonObject lastSnap = log.getAsJsonArray("snapshots").get(log.getAsJsonArray("snapshots").size() - 1).getAsJsonObject();
        assertEquals("completed", lastSnap.getAsJsonObject("state").get("status").getAsString());
    }

    private static int sumDamage(final JsonObject game) {
        int total = 0;
        for (final var pe : game.getAsJsonArray("players")) {
            for (final var ce : pe.getAsJsonObject().getAsJsonObject("cards").entrySet()) {
                total += ce.getValue().getAsJsonObject().get("damageToPlayers").getAsInt();
                total += ce.getValue().getAsJsonObject().get("damageToCreatures").getAsInt();
            }
        }
        return total;
    }

    @Test
    void phaseNamesCoverEveryForgeStep() {
        for (final PhaseType ph : PhaseType.values()) {
            assertNotNull(StateProjector.phaseName(ph), ph.name());
            assertNotNull(StateProjector.stepName(ph), ph.name());
        }
        assertEquals("combat", StateProjector.phaseName(PhaseType.COMBAT_DECLARE_BLOCKERS));
        assertEquals("declare_blockers", StateProjector.stepName(PhaseType.COMBAT_DECLARE_BLOCKERS));
    }
}
