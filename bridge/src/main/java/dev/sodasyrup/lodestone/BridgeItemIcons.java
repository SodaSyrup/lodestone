package dev.sodasyrup.lodestone;

import com.google.common.hash.Hashing;
import com.mojang.blaze3d.platform.NativeImage;
import net.minecraft.client.Minecraft;
import net.minecraft.client.renderer.texture.MissingTextureAtlasSprite;
import net.minecraft.client.resources.model.BakedModel;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.ResourceLocation;
//? if neoforge {
/*
import net.neoforged.neoforge.client.model.data.ModelData;
*/
//?}

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.LinkedHashMap;

public final class BridgeItemIcons {
    private static final int MEMORY_LIMIT = 256;

    private final Minecraft client;
    private final Path cacheDirectory;
    private final LinkedHashMap<ResourceLocation, byte[]> icons = new LinkedHashMap<>(16, 0.75f, true);
    private BakedModel missingModel;

    public BridgeItemIcons(Minecraft client) {
        this.client = client;
        this.cacheDirectory = client.gameDirectory.toPath().resolve(".lodestone/icon-cache");
    }

    public byte[] render(ResourceLocation id) {
        var newMissingModel = client.getModelManager().getMissingModel();
        if (missingModel != newMissingModel) {
            icons.clear();
            missingModel = newMissingModel;
        }
        var cached = icons.get(id);
        if (cached != null) {
            return cached;
        }
        var item = BuiltInRegistries.ITEM.getOptional(id);
        if (item.isEmpty()) {
            return null;
        }
        try {
            var model = client.getItemRenderer().getItemModelShaper().getItemModel(item.get());
            if (model == null || model == missingModel) {
                return null;
            }
            //? if neoforge {
            /*var sprite = model.getParticleIcon(ModelData.EMPTY).contents();
            *///?} else {
            var sprite = model.getParticleIcon().contents();
            //?}
            if (sprite.name().equals(MissingTextureAtlasSprite.getLocation())) {
                return null;
            }
            var texture = sprite.name().withPath(path -> "textures/" + path + ".png");
            var resource = client.getResourceManager().getResource(texture);
            if (resource.isEmpty()) {
                return null;
            }
            byte[] source;
            try (var input = resource.get().open()) {
                source = input.readAllBytes();
            }
            int width = sprite.width();
            int height = sprite.height();
            byte[] png = cachedFrame(source, width, height, sprite.getUniqueFrames().findFirst().orElse(0));
            if (icons.size() >= MEMORY_LIMIT) {
                icons.pollFirstEntry();
            }
            icons.put(id, png);
            return png;
        } catch (IOException | RuntimeException error) {
            LodestoneBridge.LOGGER.debug("Could not export item icon {}", id, error);
            return null;
        }
    }

    private byte[] cachedFrame(byte[] source, int width, int height, int frame) throws IOException {
        var hash = Hashing.sha256().newHasher().putInt(width).putInt(height).putInt(frame).putBytes(source).hash();
        var file = cacheDirectory.resolve(hash + ".png");
        try {
            if (Files.isRegularFile(file)) {
                return Files.readAllBytes(file);
            }
        } catch (IOException error) {
            LodestoneBridge.LOGGER.debug("Could not read cached item icon {}", file, error);
        }

        byte[] png;
        try (var image = NativeImage.read(source)) {
            if (width == image.getWidth() && height == image.getHeight()) {
                png = source;
            } else {
                int columns = image.getWidth() / width;
                int x = frame % columns * width;
                int y = frame / columns * height;
                try (var cropped = new NativeImage(width, height, false)) {
                    image.copyRect(cropped, x, y, 0, 0, width, height, false, false);
                    png = cropped.asByteArray();
                }
            }
        }

        try {
            Files.createDirectories(cacheDirectory);
            var temporary = Files.createTempFile(cacheDirectory, "icon-", ".png");
            try {
                Files.write(temporary, png);
                Files.move(temporary, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } finally {
                Files.deleteIfExists(temporary);
            }
        } catch (IOException error) {
            LodestoneBridge.LOGGER.debug("Could not cache item icon {}", file, error);
        }
        return png;
    }
}
