package dev.manalab.bridge.engine;

import java.io.File;
import java.util.Collection;
import java.util.List;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.function.Consumer;

import org.jupnp.UpnpServiceConfiguration;

import forge.gamemodes.match.HostedMatch;
import forge.gui.download.GuiDownloadService;
import forge.gui.interfaces.IGuiBase;
import forge.gui.interfaces.IGuiGame;
import forge.item.PaperCard;
import forge.localinstance.skin.FSkinProp;
import forge.localinstance.skin.ISkinImage;
import forge.sound.IAudioClip;
import forge.sound.IAudioMusic;
import forge.util.BuildInfo;
import forge.util.FSerializableFunction;
import forge.util.ImageFetcher;

/**
 * Forge's process-wide GUI interface for a process with no display.
 *
 * <p>Forge assumes a single "event dispatch thread" on which inputs are shown and on which user
 * actions arrive. Here it is a dedicated single-threaded executor ({@code forge-edt}). Every
 * user action the bridge forwards to Forge (button presses, card clicks) is executed on it, which
 * keeps Forge's threading assertions satisfied.</p>
 *
 * <p>Process-global dialogs (which should never appear during a bridged game) answer as
 * "dismissed" instead of choosing on the user's behalf.</p>
 */
public final class HeadlessGuiBase implements IGuiBase {

    private final String assetsDir;
    private volatile Thread edtThread;
    private final ExecutorService edt = Executors.newSingleThreadExecutor(r -> {
        final Thread t = new Thread(r, "forge-edt");
        t.setDaemon(true);
        edtThread = t;
        return t;
    });

    public HeadlessGuiBase(final String assetsDir) {
        this.assetsDir = assetsDir.endsWith("/") || assetsDir.endsWith(File.separator) ? assetsDir : assetsDir + File.separator;
    }

    public ExecutorService edt() {
        return edt;
    }

    @Override public boolean isRunningOnDesktop() { return true; }
    @Override public boolean isLibgdxPort() { return false; }
    @Override public String getCurrentVersion() { return BuildInfo.getVersionString(); }
    @Override public String getUserAgent() { return "ManaLabBridge"; }

    @Override
    public void invokeInEdtNow(final Runnable runnable) {
        if (isGuiThread()) {
            runnable.run();
        } else {
            invokeInEdtAndWait(runnable);
        }
    }

    @Override
    public void invokeInEdtLater(final Runnable runnable) {
        edt.execute(guard(runnable));
    }

    @Override
    public void invokeInEdtAndWait(final Runnable proc) {
        if (isGuiThread()) {
            proc.run();
            return;
        }
        final Future<?> f = edt.submit(guard(proc));
        try {
            f.get();
        } catch (final InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (final ExecutionException e) {
            throw new IllegalStateException(e.getCause());
        }
    }

    private static Runnable guard(final Runnable r) {
        return () -> {
            try {
                r.run();
            } catch (final RuntimeException e) {
                System.err.println("[bridge] exception on forge-edt");
                e.printStackTrace(System.err);
            }
        };
    }

    @Override
    public void runBackgroundTask(final String message, final Runnable task) {
        final Thread t = new Thread(task, "forge-bg");
        t.setDaemon(true);
        t.start();
    }

    @Override public boolean isGuiThread() { return Thread.currentThread() == edtThread; }
    @Override public String getAssetsDir() { return assetsDir; }
    @Override public ImageFetcher getImageFetcher() { return null; }
    @Override public ISkinImage getSkinIcon(final FSkinProp skinProp) { return null; }
    @Override public ISkinImage getUnskinnedIcon(final String path) { return null; }
    @Override public ISkinImage getCardArt(final PaperCard card, final boolean backFace) { return null; }
    @Override public ISkinImage createLayeredImage(final PaperCard card, final FSkinProp background, final String overlayFilename, final float opacity) { return null; }
    @Override public void clearImageCache() {}
    @Override public String encodeSymbols(final String str, final boolean formatReminderText) { return str; }
    @Override public int getAvatarCount() { return 0; }
    @Override public int getSleevesCount() { return 0; }
    @Override public float getScreenScale() { return 1f; }
    @Override public void preventSystemSleep(final boolean preventSleep) {}
    @Override public void download(final GuiDownloadService service, final Consumer<Boolean> callback) { if (callback != null) { callback.accept(false); } }
    @Override public void copyToClipboard(final String text) {}
    @Override public void browseToUrl(final String url) {}
    @Override public void showCardList(final String title, final String message, final List<PaperCard> list) {}
    @Override public boolean showBoxedProduct(final String title, final String message, final List<PaperCard> list) { return false; }

    @Override
    public void showBugReportDialog(final String title, final String text, final boolean showExitAppBtn) {
        System.err.println("[forge] " + title + "\n" + text);
    }

    @Override public void showImageDialog(final ISkinImage image, final String message, final String title) {}

    @Override
    public int showOptionDialog(final String message, final String title, final FSkinProp icon, final List<String> options, final int defaultOption) {
        System.err.println("[forge] global dialog dismissed: " + title + ": " + message);
        return -1;
    }

    @Override
    public String showInputDialog(final String message, final String title, final FSkinProp icon, final String initialInput, final List<String> inputOptions, final boolean isNumeric) {
        System.err.println("[forge] global input dialog dismissed: " + title + ": " + message);
        return initialInput == null ? "" : initialInput;
    }

    @Override public String showFileDialog(final String title, final String defaultDir) { return null; }
    @Override public File getSaveFile(final File defaultFile) { return null; }

    @Override
    public <T> List<T> order(final String title, final String top, final int remainingObjectsMin, final int remainingObjectsMax, final List<T> sourceChoices, final List<T> destChoices) {
        return sourceChoices;
    }

    @Override
    public <T> List<T> getChoices(final String message, final int min, final int max, final Collection<T> choices, final Collection<T> selected, final FSerializableFunction<T, String> display) {
        return List.of();
    }

    @Override public PaperCard chooseCard(final String title, final String message, final List<PaperCard> list) { return null; }
    @Override public boolean isSupportedAudioFormat(final File file) { return false; }
    @Override public IAudioClip createAudioClip(final String filename) { return null; }
    @Override public IAudioMusic createAudioMusic(final String filename) { return null; }
    @Override public void startAltSoundSystem(final String filename, final boolean isSynchronized) {}
    @Override public void showSpellShop() {}
    @Override public void showBazaar() {}
    @Override public IGuiGame getNewGuiGame() { return null; }
    @Override public HostedMatch hostMatch() { return new HostedMatch(); }
    @Override public UpnpServiceConfiguration getUpnpPlatformService() { return null; }
    @Override public boolean hasNetGame() { return false; }
}
