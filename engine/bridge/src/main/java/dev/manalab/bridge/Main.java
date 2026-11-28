package dev.manalab.bridge;

import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;

import dev.manalab.bridge.engine.BridgeService;
import dev.manalab.bridge.protocol.JsonRpcServer;

/**
 * Entry point of the Mana Lab Forge bridge.
 *
 * <p>Transport: newline-delimited JSON-RPC 2.0 over stdin/stdout. Standard output is reserved
 * exclusively for protocol messages. Forge writes plenty of diagnostics with
 * {@code System.out.println}, so before anything from Forge is loaded the real stdout is captured
 * for the protocol and {@code System.out} is redirected to stderr.</p>
 *
 * <p>The bridge never decides anything about Magic rules: every legal option it reports and every
 * action it performs is computed and validated by Forge.</p>
 */
public final class Main {
    private Main() {}

    public static void main(final String[] args) {
        if (System.getProperty("java.awt.headless") == null) {
            System.setProperty("java.awt.headless", "true");
        }

        final PrintStream protocolOut = new PrintStream(new FileOutputStream(FileDescriptor.out), false, StandardCharsets.UTF_8);
        final PrintStream diagnostics = new PrintStream(new FileOutputStream(FileDescriptor.err), true, StandardCharsets.UTF_8);
        System.setOut(diagnostics);

        Thread.setDefaultUncaughtExceptionHandler((t, ex) -> {
            System.err.println("[bridge] uncaught exception in thread " + t.getName());
            ex.printStackTrace(System.err);
        });

        final JsonRpcServer server = new JsonRpcServer(System.in, protocolOut);
        final BridgeService service = new BridgeService(server, BridgeInfo.load());
        service.registerHandlers();

        Runtime.getRuntime().addShutdownHook(new Thread(service::shutdownQuietly, "bridge-shutdown"));

        server.run(); // returns on stdin EOF or engine.shutdown
        service.shutdownQuietly();
        System.err.flush();
        Runtime.getRuntime().halt(0); // game threads may still be parked inside Forge; do not wait for them
    }
}
