package dev.manalab.bridge.protocol;

import com.google.gson.JsonElement;

/** An error reported to the client as a JSON-RPC error object. */
public class RpcException extends Exception {
    public static final int PARSE_ERROR = -32700;
    public static final int INVALID_REQUEST = -32600;
    public static final int METHOD_NOT_FOUND = -32601;
    public static final int INVALID_PARAMS = -32602;
    public static final int INTERNAL_ERROR = -32603;

    // Application codes (-32000..-32099 are reserved for implementation-defined server errors).
    public static final int NOT_INITIALIZED = -32000;
    public static final int NOT_FOUND = -32001;
    public static final int STALE_DECISION = -32002;
    public static final int INVALID_DECISION = -32003;
    public static final int UNSUPPORTED = -32004;
    public static final int BUSY = -32005;
    public static final int DECK_INVALID = -32006;

    private final int code;
    private final transient JsonElement data;

    public RpcException(final int code, final String message) {
        this(code, message, null);
    }

    public RpcException(final int code, final String message, final JsonElement data) {
        super(message);
        this.code = code;
        this.data = data;
    }

    public int getCode() {
        return code;
    }

    public JsonElement getData() {
        return data;
    }

    public static RpcException invalidParams(final String message) {
        return new RpcException(INVALID_PARAMS, message);
    }
}
