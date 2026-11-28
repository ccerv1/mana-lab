package dev.manalab.bridge.protocol;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonParseException;
import com.google.gson.JsonParser;

/**
 * Newline-delimited JSON-RPC 2.0 server over a pair of streams.
 *
 * <p>Requests are read on the calling thread and dispatched to a worker pool so a slow request
 * (engine initialization, a blocking decision) never stops the reader. All writes are serialized.
 * Responses may therefore arrive out of order; clients correlate them by id.</p>
 */
public final class JsonRpcServer {

    @FunctionalInterface
    public interface Handler {
        JsonElement handle(JsonObject params) throws RpcException;
    }

    public static final Gson GSON = new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
    private static final Gson COMPACT = new GsonBuilder().serializeNulls().disableHtmlEscaping().create();

    private final BufferedReader in;
    private final PrintStream out;
    private final Map<String, Handler> handlers = new ConcurrentHashMap<>();
    private final AtomicBoolean running = new AtomicBoolean(true);
    private final AtomicInteger workerIds = new AtomicInteger();
    private final ExecutorService workers = Executors.newCachedThreadPool(r -> {
        final Thread t = new Thread(r, "rpc-worker-" + workerIds.incrementAndGet());
        t.setDaemon(true);
        return t;
    });

    public JsonRpcServer(final InputStream in, final PrintStream out) {
        this.in = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
        this.out = out;
    }

    public void register(final String method, final Handler handler) {
        handlers.put(method, handler);
    }

    /** Reads until EOF or {@link #stop()}. */
    public void run() {
        try {
            String line;
            while (running.get() && (line = in.readLine()) != null) {
                if (line.isBlank()) {
                    continue;
                }
                handleLine(line);
            }
        } catch (final IOException e) {
            System.err.println("[bridge] stdin closed: " + e);
        }
        running.set(false);
        workers.shutdownNow();
    }

    public void stop() {
        running.set(false);
        try {
            in.close();
        } catch (final IOException ignored) {
            // closing stdin only unblocks the reader
        }
    }

    private void handleLine(final String line) {
        final JsonObject msg;
        try {
            final JsonElement parsed = JsonParser.parseString(line);
            if (!parsed.isJsonObject()) {
                sendError(JsonNull.INSTANCE, RpcException.INVALID_REQUEST, "Expected a JSON object", null);
                return;
            }
            msg = parsed.getAsJsonObject();
        } catch (final JsonParseException e) {
            sendError(JsonNull.INSTANCE, RpcException.PARSE_ERROR, "Parse error: " + e.getMessage(), null);
            return;
        }

        final JsonElement id = msg.has("id") ? msg.get("id") : null;
        if (!msg.has("jsonrpc") || !"2.0".equals(safeString(msg.get("jsonrpc")))
                || !msg.has("method") || !msg.get("method").isJsonPrimitive()) {
            sendError(id == null ? JsonNull.INSTANCE : id, RpcException.INVALID_REQUEST, "Invalid JSON-RPC request", null);
            return;
        }
        if (id != null && !(id.isJsonPrimitive() && (id.getAsJsonPrimitive().isString() || id.getAsJsonPrimitive().isNumber()))) {
            sendError(JsonNull.INSTANCE, RpcException.INVALID_REQUEST, "id must be a string or number", null);
            return;
        }

        final String method = msg.get("method").getAsString();
        final JsonElement rawParams = msg.get("params");
        final JsonObject params;
        if (rawParams == null || rawParams.isJsonNull()) {
            params = new JsonObject();
        } else if (rawParams.isJsonObject()) {
            params = rawParams.getAsJsonObject();
        } else {
            if (id != null) {
                sendError(id, RpcException.INVALID_PARAMS, "params must be an object", null);
            }
            return;
        }

        final Handler handler = handlers.get(method);
        if (handler == null) {
            if (id != null) {
                sendError(id, RpcException.METHOD_NOT_FOUND, "Method not found: " + method, null);
            }
            return;
        }

        workers.execute(() -> {
            try {
                final JsonElement result = handler.handle(params);
                if (id != null) {
                    sendResult(id, result == null ? JsonNull.INSTANCE : result);
                }
            } catch (final RpcException e) {
                if (id != null) {
                    sendError(id, e.getCode(), e.getMessage(), e.getData());
                }
            } catch (final RuntimeException | Error e) {
                System.err.println("[bridge] internal error in " + method);
                e.printStackTrace(System.err);
                if (id != null) {
                    sendError(id, RpcException.INTERNAL_ERROR, e.getClass().getSimpleName() + ": " + e.getMessage(), null);
                }
            }
        });
    }

    private static String safeString(final JsonElement e) {
        return e != null && e.isJsonPrimitive() ? e.getAsString() : null;
    }

    public void sendResult(final JsonElement id, final JsonElement result) {
        final JsonObject o = new JsonObject();
        o.addProperty("jsonrpc", "2.0");
        o.add("id", id);
        o.add("result", result);
        write(o);
    }

    public void sendError(final JsonElement id, final int code, final String message, final JsonElement data) {
        final JsonObject err = new JsonObject();
        err.addProperty("code", code);
        err.addProperty("message", message == null ? "" : message);
        if (data != null) {
            err.add("data", data);
        }
        final JsonObject o = new JsonObject();
        o.addProperty("jsonrpc", "2.0");
        o.add("id", id);
        o.add("error", err);
        write(o);
    }

    public void notify(final String method, final JsonElement params) {
        final JsonObject o = new JsonObject();
        o.addProperty("jsonrpc", "2.0");
        o.addProperty("method", method);
        o.add("params", params == null ? new JsonObject() : params);
        write(o);
    }

    private void write(final JsonObject message) {
        final String line = COMPACT.toJson(message);
        synchronized (out) {
            out.print(line);
            out.print('\n');
            out.flush();
        }
    }
}
