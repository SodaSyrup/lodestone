package dev.sodasyrup.lodestone.loaders.fabric;

//? if fabric {
import dev.sodasyrup.lodestone.LodestoneBridge;
import net.fabricmc.api.ModInitializer;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.loader.api.FabricLoader;
import net.fabricmc.loader.api.ModContainer;
import net.fabricmc.loader.api.metadata.version.VersionPredicate;

import java.util.List;
import java.util.stream.Collectors;

public final class FabricEntrypoint implements ModInitializer {
    @Override
    public void onInitialize() {
        LodestoneBridge.setModSupplier(FabricEntrypoint::installedMods);
        ServerLifecycleEvents.SERVER_STARTING.register(server ->
                LodestoneBridge.startDedicated("fabric", FabricLoader.getInstance().getGameDir(), server));
        ServerLifecycleEvents.SERVER_STARTED.register(LodestoneBridge::serverStarted);
        ServerLifecycleEvents.SERVER_STOPPING.register(LodestoneBridge::serverStopping);
    }

    private static List<LodestoneBridge.InstalledMod> installedMods() {
        return FabricLoader.getInstance().getAllMods().stream().map(ModContainer::getMetadata).map(mod -> {
            var dependencies = mod.getDependencies().stream().filter(dependency -> dependency.getKind().isPositive())
                    .map(dependency -> {
                        String range = dependency.getVersionRequirements().stream()
                                .map(VersionPredicate::toString).collect(Collectors.joining(" || "));
                        return new LodestoneBridge.ModDependency(dependency.getModId(),
                                !dependency.getKind().isSoft(), range.isBlank() ? null : range);
                    }).toList();
            String description = mod.getDescription();
            return new LodestoneBridge.InstalledMod(mod.getId(), mod.getName(),
                    mod.getVersion().getFriendlyString(), description.isBlank() ? null : description, dependencies);
        }).toList();
    }
}
//?}
