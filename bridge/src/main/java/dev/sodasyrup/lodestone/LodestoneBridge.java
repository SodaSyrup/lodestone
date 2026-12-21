package dev.sodasyrup.lodestone;

import com.mojang.logging.LogUtils;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import org.slf4j.Logger;

import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Function;
import java.util.function.Supplier;

public final class LodestoneBridge {
    public static final String MOD_ID = "lodestone_bridge";
    static final Logger LOGGER = LogUtils.getLogger();
    static final String MINECRAFT_VERSION = "1.21.1";
    static final int PROTOCOL_VERSION = 1;

    private static final AtomicLong WORLD_GENERATION = new AtomicLong(0);
    private static BridgeHttpServer bridge;
    static volatile MinecraftServer server;
    static volatile Client client;
    private static volatile Supplier<List<InstalledMod>> modSupplier = List::of;

    private static volatile Supplier<List<ConfigSpec>> configSupplier = List::of;

    private LodestoneBridge() {
    }

    record Client(Executor executor, Supplier<CompletableFuture<Void>> reload, Runnable stop,
                  Function<ResourceLocation, byte[]> iconRenderer) {
    }

    public record InstalledMod(String id, String name, String version, String description,
                               List<ModDependency> dependencies) {
    }

    public record ModDependency(String modId, boolean mandatory, String versionRange) {
    }

    public record ConfigSpec(String modId, String file, String key, Object defaultValue, String comment,
                             ConfigRange range, String reloadScope, boolean requiresWorldRestart,
                             boolean requiresGameRestart) {
    }

    public record ConfigRange(Number min, Number max) {
    }

    public static void setConfigSupplier(Supplier<List<ConfigSpec>> supplier) {
        configSupplier = supplier;
    }

    static List<ConfigSpec> configSpecs() {
        return configSupplier.get();
    }

    public static void setModSupplier(Supplier<List<InstalledMod>> supplier) {
        modSupplier = supplier;
    }

    static List<InstalledMod> installedMods() {
        return modSupplier.get();
    }

    public static synchronized void startClient(String loader, Path gameDirectory, Executor executor,
                                                Supplier<CompletableFuture<Void>> reload, Runnable stop,
                                                Function<ResourceLocation, byte[]> iconRenderer) {
        client = new Client(executor, reload, stop, iconRenderer);
        start(loader, gameDirectory);
    }

    public static synchronized void startDedicated(String loader, Path gameDirectory, MinecraftServer started) {
        if (started.isDedicatedServer()) {
            start(loader, gameDirectory);
        }
    }

    static long worldGeneration() {
        return WORLD_GENERATION.get();
    }

    public static synchronized void serverStarted(MinecraftServer started) {
        WORLD_GENERATION.incrementAndGet();
        server = started;
        if (bridge != null) {
            bridge.worldChanged(true);
        }
    }

    public static synchronized void serverStopping(MinecraftServer stopping) {
        if (server == stopping) {
            server = null;
            if (bridge != null) {
                bridge.worldChanged(false);
            }
        }
        if (stopping.isDedicatedServer()) {
            stop();
        }
    }

    private static void start(String loader, Path gameDirectory) {
        if (bridge != null) {
            return;
        }
        try {
            bridge = BridgeHttpServer.open(loader, gameDirectory);
        } catch (Exception error) {
            LOGGER.error("Could not start Lodestone Bridge", error);
        }
    }

    public static synchronized void stop() {
        client = null;
        if (bridge != null) {
            bridge.close();
            bridge = null;
        }
    }
}
