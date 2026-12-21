package dev.sodasyrup.lodestone.loaders.fabric;

//? if fabric {
import dev.sodasyrup.lodestone.BridgeItemIcons;
import dev.sodasyrup.lodestone.LodestoneBridge;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientLifecycleEvents;

public final class FabricClientEntrypoint implements ClientModInitializer {
    @Override
    public void onInitializeClient() {
        ClientLifecycleEvents.CLIENT_STARTED.register(client ->
                LodestoneBridge.startClient("fabric", client.gameDirectory.toPath(), client,
                        client::reloadResourcePacks, client::stop, new BridgeItemIcons(client)::render));
        ClientLifecycleEvents.CLIENT_STOPPING.register(client -> LodestoneBridge.stop());
    }
}
//?}
