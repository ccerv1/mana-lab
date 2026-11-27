package dev.manalab.bridge;

import java.io.IOException;
import java.io.InputStream;
import java.util.Properties;

/** Build-time metadata baked into the bridge jar (see manalab-bridge.properties). */
public record BridgeInfo(String bridgeVersion, String protocolVersion, String forgeVersion, String forgeCommit) {

    public static BridgeInfo load() {
        final Properties p = new Properties();
        try (InputStream in = BridgeInfo.class.getResourceAsStream("/manalab-bridge.properties")) {
            if (in != null) {
                p.load(in);
            }
        } catch (final IOException e) {
            System.err.println("[bridge] could not read build metadata: " + e);
        }
        String commit = p.getProperty("forge.commit", "unknown");
        final String override = System.getProperty("manalab.forge.commit");
        if (override != null && !override.isBlank()) {
            commit = override;
        }
        return new BridgeInfo(
                p.getProperty("bridge.version", "dev"),
                p.getProperty("protocol.version", "0.0.0"),
                p.getProperty("forge.version", "unknown"),
                commit);
    }
}
