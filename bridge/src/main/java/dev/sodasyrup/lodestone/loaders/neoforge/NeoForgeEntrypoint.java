package dev.sodasyrup.lodestone.loaders.neoforge;

//? if neoforge {
/*
import com.electronwill.nightconfig.core.UnmodifiableConfig;
import dev.sodasyrup.lodestone.LodestoneBridge;
import net.neoforged.fml.ModList;
import net.neoforged.fml.common.Mod;
import net.neoforged.fml.config.ModConfig;
import net.neoforged.fml.config.ModConfigs;
import net.neoforged.fml.loading.FMLPaths;
import net.neoforged.neoforge.common.ModConfigSpec;
import net.neoforged.neoforge.common.NeoForge;
import net.neoforged.neoforge.event.GameShuttingDownEvent;
import net.neoforged.neoforge.event.server.ServerStartedEvent;
import net.neoforged.neoforge.event.server.ServerStartingEvent;
import net.neoforged.neoforge.event.server.ServerStoppingEvent;
import net.neoforged.neoforgespi.language.IModInfo.DependencyType;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

@Mod(LodestoneBridge.MOD_ID)
public final class NeoForgeEntrypoint {
    public NeoForgeEntrypoint() {
        LodestoneBridge.setConfigSupplier(NeoForgeEntrypoint::configSpecs);
        LodestoneBridge.setModSupplier(NeoForgeEntrypoint::installedMods);
        NeoForge.EVENT_BUS.addListener((ServerStartingEvent event) ->
                LodestoneBridge.startDedicated("neoforge", FMLPaths.GAMEDIR.get(), event.getServer()));
        NeoForge.EVENT_BUS.addListener((ServerStartedEvent event) ->
                LodestoneBridge.serverStarted(event.getServer()));
        NeoForge.EVENT_BUS.addListener((ServerStoppingEvent event) ->
                LodestoneBridge.serverStopping(event.getServer()));
        NeoForge.EVENT_BUS.addListener((GameShuttingDownEvent event) -> LodestoneBridge.stop());
    }

    private static List<LodestoneBridge.ConfigSpec> configSpecs() {
        var entries = new ArrayList<LodestoneBridge.ConfigSpec>();
        for (ModConfig config : ModConfigs.getFileMap().values()) {
            if (config.getLoadedConfig() != null && config.getSpec() instanceof ModConfigSpec spec) {
                addConfigEntries(entries, config, spec.getSpec(), "");
            }
        }
        return entries.stream().sorted(Comparator.comparing(LodestoneBridge.ConfigSpec::modId)
                .thenComparing(LodestoneBridge.ConfigSpec::file).thenComparing(LodestoneBridge.ConfigSpec::key))
                .toList();
    }

    private static void addConfigEntries(List<LodestoneBridge.ConfigSpec> entries, ModConfig config,
                                         UnmodifiableConfig section, String prefix) {
        for (var entry : section.entrySet()) {
            String key = prefix + entry.getKey();
            if (entry.getValue() instanceof UnmodifiableConfig nested) {
                addConfigEntries(entries, config, nested, key + ".");
            } else if (entry.getValue() instanceof ModConfigSpec.ValueSpec value) {
                try {
                    var configEntry = configEntry(config, key, value);
                    if (configEntry != null) {
                        entries.add(configEntry);
                    }
                } catch (RuntimeException ignored) {
                    // A mod can supply a default that fails when read.
                }
            }
        }
    }

    private static LodestoneBridge.ConfigSpec configEntry(ModConfig config, String key,
                                                         ModConfigSpec.ValueSpec value) {
        Object defaultValue = configValue(value.getDefault(), 0);
        if (defaultValue == null) {
            return null;
        }
        var range = value.getRange();
        var numericRange = range != null && range.getMin() instanceof Number min
                && range.getMax() instanceof Number max && finiteNumber(min) && finiteNumber(max)
                ? new LodestoneBridge.ConfigRange(min, max) : null;
        var restart = value.restartType();
        String scope = switch (restart) {
            case WORLD -> "WORLD_RESTART";
            case GAME -> "GAME_RESTART";
            case NONE -> config.getType() == ModConfig.Type.CLIENT ? "CLIENT_ASSETS" : "SERVER_DATA";
        };
        return new LodestoneBridge.ConfigSpec(config.getModId(), config.getFileName(), key, defaultValue,
                value.getComment(), numericRange, scope, restart == ModConfigSpec.RestartType.WORLD,
                restart == ModConfigSpec.RestartType.GAME);
    }

    private static boolean finiteNumber(Number value) {
        return Double.isFinite(value.doubleValue());
    }

    private static Object configValue(Object value, int depth) {
        if (value instanceof String || value instanceof Boolean) {
            return value;
        }
        if (value instanceof Number number && finiteNumber(number)) {
            return number instanceof Byte || number instanceof Short || number instanceof Integer
                    || number instanceof Long ? number : number.doubleValue();
        }
        if (value instanceof Enum<?> constant) {
            return constant.name();
        }
        if (value instanceof List<?> list && depth < 32) {
            var values = new ArrayList<>();
            for (Object element : list) {
                Object converted = configValue(element, depth + 1);
                if (converted == null) {
                    return null;
                }
                values.add(converted);
            }
            return values;
        }
        return null;
    }

    private static List<LodestoneBridge.InstalledMod> installedMods() {
        return ModList.get().getMods().stream().map(mod -> {
            var dependencies = mod.getDependencies().stream()
                    .filter(dependency -> dependency.getType() == DependencyType.REQUIRED
                            || dependency.getType() == DependencyType.OPTIONAL)
                    .map(dependency -> {
                        String range = dependency.getVersionRange().toString();
                        return new LodestoneBridge.ModDependency(dependency.getModId(),
                                dependency.getType() == DependencyType.REQUIRED, range.isBlank() ? null : range);
                    }).toList();
            String description = mod.getDescription();
            return new LodestoneBridge.InstalledMod(mod.getModId(), mod.getDisplayName(),
                    mod.getVersion().toString(), description.isBlank() ? null : description, dependencies);
        }).toList();
    }
}
*/
//?}
