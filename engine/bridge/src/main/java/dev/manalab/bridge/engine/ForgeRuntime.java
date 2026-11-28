package dev.manalab.bridge.engine;

import java.io.File;

import forge.gui.GuiBase;
import forge.localinstance.properties.ForgeConstants;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.model.FModel;

/**
 * One-time, process-wide initialization of Forge (card database, AI profiles, preferences).
 *
 * <p>Forge keeps a great deal of static state, so each bridge process hosts exactly one Forge
 * runtime. Concurrency across games is achieved with separate bridge processes.</p>
 */
public final class ForgeRuntime {
    private static volatile HeadlessGuiBase gui;
    private static volatile boolean initialized;
    private static volatile long initMillis;

    private ForgeRuntime() {}

    public static synchronized HeadlessGuiBase initialize(final String assetsDir, final boolean lazyCardScripts) {
        if (initialized) {
            return gui;
        }
        final File res = new File(assetsDir, "res");
        if (!res.isDirectory()) {
            throw new IllegalStateException("Forge resources not found: " + res.getAbsolutePath());
        }
        final long start = System.currentTimeMillis();
        gui = new HeadlessGuiBase(assetsDir);
        GuiBase.setInterface(gui);
        FModel.initialize(null, prefs -> {
            prefs.setPref(FPref.LOAD_CARD_SCRIPTS_LAZILY, lazyCardScripts);
            prefs.setPref(FPref.UI_LANGUAGE, "en-US");
            // Ask Forge to report the cards a prompt considers worth acting on; the bridge forwards
            // them as decision options instead of guessing which cards are playable.
            prefs.setPref(FPref.UI_SHOW_ACTIONABLE_HIGHLIGHTS, true);
            // Pacing belongs to the client, not to Thread.sleep calls inside the engine.
            prefs.setPref(FPref.YIELD_SKIP_PHASE_DELAY, true);
            prefs.setPref(FPref.YIELD_SKIP_RESOLVE_DELAY, true);
            prefs.setPref(FPref.UI_ENABLE_SOUNDS, false);
            // Live undo is out of scope until it is validated end to end (spec 15.2).
            prefs.setPref(FPref.UI_UNDO_MODE, ForgeConstants.UNDO_MODE_OFF);
            return null;
        });
        initMillis = System.currentTimeMillis() - start;
        initialized = true;
        return gui;
    }

    public static boolean isInitialized() {
        return initialized;
    }

    public static HeadlessGuiBase gui() {
        return gui;
    }

    public static long initMillis() {
        return initMillis;
    }
}
