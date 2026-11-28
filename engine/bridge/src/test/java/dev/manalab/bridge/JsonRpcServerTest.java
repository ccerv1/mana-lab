package dev.manalab.bridge;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.JsonPrimitive;

import dev.manalab.bridge.protocol.JsonRpcServer;
import dev.manalab.bridge.protocol.RpcException;

class JsonRpcServerTest {

    private static List<JsonObject> run(final String input, final int expectedLines) throws Exception {
        final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        final PrintStream out = new PrintStream(bytes, true, StandardCharsets.UTF_8);
        final JsonRpcServer server = new JsonRpcServer(new ByteArrayInputStream(input.getBytes(StandardCharsets.UTF_8)), out);
        server.register("echo", p -> p);
        server.register("fail", p -> {
            throw new RpcException(RpcException.STALE_DECISION, "too late");
        });
        server.register("boom", p -> {
            throw new IllegalStateException("bug");
        });
        server.run();
        // handlers run on worker threads; wait for their output
        final long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        List<JsonObject> lines = new ArrayList<>();
        while (System.nanoTime() < deadline) {
            lines = parse(bytes.toString(StandardCharsets.UTF_8));
            if (lines.size() >= expectedLines) {
                break;
            }
            Thread.sleep(10);
        }
        return lines;
    }

    private static List<JsonObject> parse(final String text) {
        final List<JsonObject> out = new ArrayList<>();
        for (final String line : text.split("\n")) {
            if (!line.isBlank()) {
                out.add(JsonParser.parseString(line).getAsJsonObject());
            }
        }
        return out;
    }

    private static JsonObject byId(final List<JsonObject> lines, final String id) {
        for (final JsonObject o : lines) {
            if (o.has("id") && !o.get("id").isJsonNull() && o.get("id").getAsString().equals(id)) {
                return o;
            }
        }
        throw new AssertionError("no response with id " + id + " in " + lines);
    }

    @Test
    void reportsParseErrorsAndKeepsReading() throws Exception {
        final List<JsonObject> lines = run("not json\n{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"echo\",\"params\":{\"a\":1}}\n", 2);
        assertEquals(2, lines.size(), lines.toString());
        final JsonObject parseError = lines.stream().filter(o -> o.get("id").isJsonNull()).findFirst().orElseThrow();
        assertEquals(RpcException.PARSE_ERROR, parseError.getAsJsonObject("error").get("code").getAsInt());
        assertEquals(1, byId(lines, "1").getAsJsonObject("result").get("a").getAsInt());
    }

    @Test
    void mapsHandlerErrorsToJsonRpcErrors() throws Exception {
        final String input = String.join("\n",
                "{\"jsonrpc\":\"2.0\",\"id\":\"a\",\"method\":\"missing\"}",
                "{\"jsonrpc\":\"2.0\",\"id\":\"b\",\"method\":\"fail\"}",
                "{\"jsonrpc\":\"2.0\",\"id\":\"c\",\"method\":\"boom\"}",
                "{\"jsonrpc\":\"2.0\",\"id\":\"d\",\"method\":\"echo\",\"params\":[1,2]}",
                "{\"jsonrpc\":\"1.0\",\"id\":\"e\",\"method\":\"echo\"}",
                "{\"jsonrpc\":\"2.0\",\"method\":\"echo\"}") + "\n";
        final List<JsonObject> lines = run(input, 5);
        assertEquals(RpcException.METHOD_NOT_FOUND, byId(lines, "a").getAsJsonObject("error").get("code").getAsInt());
        assertEquals(RpcException.STALE_DECISION, byId(lines, "b").getAsJsonObject("error").get("code").getAsInt());
        assertEquals(RpcException.INTERNAL_ERROR, byId(lines, "c").getAsJsonObject("error").get("code").getAsInt());
        assertEquals(RpcException.INVALID_PARAMS, byId(lines, "d").getAsJsonObject("error").get("code").getAsInt());
        assertEquals(RpcException.INVALID_REQUEST, byId(lines, "e").getAsJsonObject("error").get("code").getAsInt());
        // the notification-style request (no id) gets no response
        assertEquals(5, lines.size(), lines.toString());
    }

    @Test
    void notificationsAreWellFormedAndSerializeNulls() {
        final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        final JsonRpcServer server = new JsonRpcServer(new ByteArrayInputStream(new byte[0]),
                new PrintStream(bytes, true, StandardCharsets.UTF_8));
        final JsonObject params = new JsonObject();
        params.add("winnerSeat", null);
        params.add("x", new JsonPrimitive(3));
        server.notify("simulation.gameCompleted", params);
        final JsonObject o = JsonParser.parseString(bytes.toString(StandardCharsets.UTF_8).trim()).getAsJsonObject();
        assertEquals("2.0", o.get("jsonrpc").getAsString());
        assertEquals("simulation.gameCompleted", o.get("method").getAsString());
        assertTrue(o.getAsJsonObject("params").has("winnerSeat"), "null members must be present on the wire");
    }
}
