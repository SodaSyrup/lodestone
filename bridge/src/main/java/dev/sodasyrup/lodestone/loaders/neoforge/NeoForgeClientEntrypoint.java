package dev.sodasyrup.lodestone.loaders.neoforge;

//? if neoforge {
/*
import dev.sodasyrup.lodestone.BridgeItemIcons;
import dev.sodasyrup.lodestone.LodestoneBridge;
import net.minecraft.client.Minecraft;
import net.neoforged.api.distmarker.Dist;
import net.neoforged.fml.common.Mod;
import net.neoforged.neoforge.client.event.ClientTickEvent;
import net.neoforged.neoforge.common.NeoForge;

import java.util.function.Consumer;

@Mod(value = LodestoneBridge.MOD_ID, dist = Dist.CLIENT)
public final class NeoForgeClientEntrypoint {
    private final Consumer<ClientTickEvent.Post> firstTick = this::onFirstTick;

    public NeoForgeClientEntrypoint() {
        NeoForge.EVENT_BUS.addListener(firstTick);
    }

    private void onFirstTick(ClientTickEvent.Post event) {
        Minecraft client = Minecraft.getInstance();
        LodestoneBridge.startClient("neoforge", client.gameDirectory.toPath(), client,
                client::reloadResourcePacks, client::stop, new BridgeItemIcons(client)::render);
        NeoForge.EVENT_BUS.unregister(firstTick);
    }
}
*/
//?}
