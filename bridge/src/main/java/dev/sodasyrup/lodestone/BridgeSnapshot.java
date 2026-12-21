package dev.sodasyrup.lodestone;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.mojang.serialization.Encoder;
import com.mojang.serialization.JsonOps;
import net.minecraft.client.Minecraft;
import net.minecraft.core.Registry;
import net.minecraft.core.RegistryAccess;
import net.minecraft.core.component.DataComponents;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.RegistryOps;
import net.minecraft.resources.ResourceKey;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import net.minecraft.util.RandomSource;
import net.minecraft.world.entity.ai.attributes.AttributeModifier;
import net.minecraft.world.entity.ai.attributes.Attributes;
import net.minecraft.world.entity.npc.VillagerTrades;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.item.ArmorItem;
import net.minecraft.world.item.Item.TooltipContext;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.ProjectileWeaponItem;
import net.minecraft.world.item.TieredItem;
import net.minecraft.world.item.TooltipFlag;
import net.minecraft.world.item.component.ItemAttributeModifiers;
import net.minecraft.world.item.component.Tool;
import net.minecraft.world.item.crafting.AbstractCookingRecipe;
import net.minecraft.world.item.crafting.Ingredient;
import net.minecraft.world.item.crafting.RecipeHolder;
import net.minecraft.world.item.crafting.ShapedRecipe;
import net.minecraft.world.item.crafting.SmithingRecipe;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.Property;
import net.minecraft.world.level.storage.loot.LootTable;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.stream.Stream;

record BridgeSnapshot(BridgeSnapshot.Metadata metadata, List<BridgeSnapshot.Item> items,
                      List<BridgeSnapshot.Tag> tags, List<BridgeSnapshot.Recipe> recipes,
                      List<LodestoneBridge.InstalledMod> mods,
                      List<LodestoneBridge.ConfigSpec> configSpecs, List<BridgeSnapshot.Block> blocks,
                      List<BridgeSnapshot.Entity> entities, List<BridgeSnapshot.Loot> lootTables,
                      List<BridgeSnapshot.VillagerTrade> villagerTrades, BridgeSnapshot.Worldgen worldgen) {
    private static final Set<String> INGREDIENT_FIELDS = Set.of("ingredient", "ingredients", "input", "inputs");
    private static final List<String> SMITHING_FIELDS = List.of("template", "base", "addition");
    private static final Set<String> RESULT_FIELDS = Set.of("result", "results", "output", "outputs");

    interface Entry {
        String id();
    }

    record Metadata(String id, int protocolVersion, String capturedAt, String minecraftVersion, String loader) {
    }

    record Item(String id, String name, int maxStackSize, String modId, List<String> tooltip,
                JsonObject stats) implements Entry {
    }

    record Tag(String id, String registry, List<String> entries) implements Entry {
    }

    record Recipe(String id, String type, Integer width, Integer height, List<Map<String, String>> ingredients,
                  List<Map<String, String>> grid, Result result, Integer cookingTime, Float experience) implements Entry {
    }

    record Result(String item, int count) {
    }

    record Block(String id, String name, String modId, List<BlockProperty> properties,
                 Map<String, String> defaultState, String blockEntityType, float destroyTime,
                 float explosionResistance, int lightEmission, boolean requiresCorrectTool) implements Entry {
    }

    record BlockProperty(String name, List<String> values) {
    }

    record Entity(String id, String name, String modId, String category, float width, float height) implements Entry {
    }

    record Loot(String id, int poolsCount, List<String> itemIds) implements Entry {
    }

    record VillagerTrade(String profession, int level, int listingCount, List<TradeOffer> sampleOffers) {
    }

    record TradeOffer(Result costA, Result costB, Result result) {
    }

    record Worldgen(List<String> biomes, List<String> structures, List<String> placedFeatures,
                    List<String> dimensions) {
    }

    static List<Item> captureClientItems() {
        var client = Minecraft.getInstance();
        var level = client.level;
        var context = level == null ? null : TooltipContext.of(level);
        return captureItems(true, context, client.player);
    }

    private static List<Item> captureItems(boolean localized, TooltipContext context,
                                           Player player) {
        return BuiltInRegistries.ITEM.entrySet().stream().map(entry -> {
            var id = entry.getKey().location();
            var stack = entry.getValue().getDefaultInstance();
            String name = localized ? stack.getHoverName().getString() : entry.getValue().getDescriptionId();
            var tooltip = context == null ? null : tooltip(stack, context, player);
            return new Item(id.toString(), name, stack.getMaxStackSize(), id.getNamespace(), tooltip, itemStats(stack));
        }).sorted(Comparator.comparing(Item::id)).toList();
    }

    private static JsonObject itemStats(ItemStack stack) {
        try {
            var stats = new JsonObject();
            int durability = stack.getMaxDamage();
            if (durability > 0) stats.addProperty("maxDamage", durability);

            var totals = new HashMap<String, Double>();
            var modifiers = stack.getOrDefault(DataComponents.ATTRIBUTE_MODIFIERS, ItemAttributeModifiers.EMPTY);
            for (var entry : modifiers.modifiers()) {
                if (entry.modifier().operation() != AttributeModifier.Operation.ADD_VALUE) continue;
                var attribute = entry.attribute();
                String key;
                if (attribute.equals(Attributes.ATTACK_DAMAGE)) key = "attackDamage";
                else if (attribute.equals(Attributes.ATTACK_SPEED)) key = "attackSpeed";
                else if (attribute.equals(Attributes.ARMOR)) key = "armor";
                else if (attribute.equals(Attributes.ARMOR_TOUGHNESS)) key = "armorToughness";
                else if (attribute.equals(Attributes.KNOCKBACK_RESISTANCE)) key = "knockbackResistance";
                else continue;
                totals.merge(key, entry.modifier().amount(), Double::sum);
            }
            totals.computeIfPresent("attackDamage", (key, damage) -> damage + 1.0);
            totals.computeIfPresent("attackSpeed", (key, speed) -> speed + 4.0);
            totals.forEach((key, value) -> stats.addProperty(key, roundStat(value)));

            Tool tool = stack.get(DataComponents.TOOL);
            if (tool != null) {
                double speed = tool.rules().stream().mapToDouble(rule -> rule.speed().orElse(0f))
                        .max().orElse(tool.defaultMiningSpeed());
                if (speed > 1.0) stats.addProperty("miningSpeed", roundStat(speed));
            }
            if (!stats.has("maxDamage") && !stats.has("attackDamage") && !stats.has("armor")
                    && !stats.has("armorToughness") && !stats.has("miningSpeed")) return null;

            var item = stack.getItem();
            int enchantmentValue = item.getEnchantmentValue();
            if (enchantmentValue > 0) stats.addProperty("enchantmentValue", enchantmentValue);
            if (item instanceof ArmorItem armor) {
                switch (armor.getType()) {
                    case HELMET -> stats.addProperty("equipmentSlot", "head");
                    case CHESTPLATE -> stats.addProperty("equipmentSlot", "chest");
                    case LEGGINGS -> stats.addProperty("equipmentSlot", "legs");
                    case BOOTS -> stats.addProperty("equipmentSlot", "feet");
                }
            } else if (item instanceof TieredItem || item instanceof ProjectileWeaponItem
                    || tool != null || stats.has("attackDamage")) {
                stats.addProperty("equipmentSlot", "mainhand");
            }
            return stats;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static double roundStat(double value) {
        return Math.round(value * 100.0) / 100.0;
    }

    private static List<String> tooltip(ItemStack stack, TooltipContext context,
                                        Player player) {
        try {
            var lines = stack.getTooltipLines(context, player, TooltipFlag.Default.NORMAL);
            var text = new ArrayList<String>();
            for (int i = 1; i < lines.size() && i <= 12; i++) {
                text.add(lines.get(i).getString().trim());
            }
            while (!text.isEmpty() && text.getLast().isBlank()) {
                text.removeLast();
            }
            return text.isEmpty() ? null : text;
        } catch (Throwable ignored) {
            return null;
        }
    }

    static BridgeSnapshot capture(String loader, MinecraftServer server, List<Item> clientItems) {
        boolean localized = clientItems != null;
        var items = localized ? clientItems : captureItems(false, null, null);
        List<Tag> tags = new ArrayList<>();
        List<Recipe> recipes = new ArrayList<>();
        if (server == null) {
            addTags(tags, BuiltInRegistries.ITEM);
            addTags(tags, BuiltInRegistries.BLOCK);
        } else {
            var registries = server.registryAccess();
            addTags(tags, registries.registry(Registries.ITEM).orElse(BuiltInRegistries.ITEM));
            addTags(tags, registries.registry(Registries.BLOCK).orElse(BuiltInRegistries.BLOCK));
            var ops = registries.createSerializationContext(JsonOps.INSTANCE);
            for (var holder : server.getRecipeManager().getRecipes()) {
                recipes.add(recipe(holder, server, ops));
            }
        }
        recipes.sort(Comparator.comparing(Recipe::id));
        var metadata = new Metadata(UUID.randomUUID().toString(), LodestoneBridge.PROTOCOL_VERSION,
                Instant.now().toString(), LodestoneBridge.MINECRAFT_VERSION, loader);
        var mods = LodestoneBridge.installedMods().stream()
                .sorted(Comparator.comparing(LodestoneBridge.InstalledMod::id)).toList();
        return new BridgeSnapshot(metadata, items, tags, recipes, mods, LodestoneBridge.configSpecs(),
                blocks(localized), entities(localized), lootTables(server), captureVillagerTrades(), worldgen(server));
    }

    private static List<Block> blocks(boolean localized) {
        var blockEntityTypes = BlockEntityTypes.BY_BLOCK;
        return BuiltInRegistries.BLOCK.entrySet().stream().map(entry -> {
            var id = entry.getKey().location();
            var block = entry.getValue();
            var state = block.defaultBlockState();
            var defaults = new TreeMap<String, String>();
            var properties = state.getProperties().stream().map(property -> {
                defaults.put(property.getName(), propertyValue(property, state));
                return blockProperty(property);
            }).sorted(Comparator.comparing(BlockProperty::name)).toList();
            String name = localized ? block.getName().getString() : block.getDescriptionId();
            return new Block(id.toString(), name, id.getNamespace(), properties, defaults, blockEntityTypes.get(block),
                    block.defaultDestroyTime(), block.getExplosionResistance(), state.getLightEmission(),
                    state.requiresCorrectToolForDrops());
        }).sorted(Comparator.comparing(Block::id)).toList();
    }

    private static class BlockEntityTypes {
        private static final Map<net.minecraft.world.level.block.Block, String> BY_BLOCK = index();

        private static Map<net.minecraft.world.level.block.Block, String> index() {
            var types = BuiltInRegistries.BLOCK_ENTITY_TYPE.entrySet().stream()
                    .sorted(Comparator.comparing(entry -> entry.getKey().location())).toList();
            var byBlock = new HashMap<net.minecraft.world.level.block.Block, String>();
            for (var block : BuiltInRegistries.BLOCK) {
                var state = block.defaultBlockState();
                for (var entry : types) {
                    if (entry.getValue().isValid(state)) {
                        byBlock.put(block, entry.getKey().location().toString());
                        break;
                    }
                }
            }
            return Map.copyOf(byBlock);
        }
    }

    private static <T extends Comparable<T>> String propertyValue(Property<T> property,
                                                                  BlockState state) {
        return property.getName(state.getValue(property));
    }

    private static <T extends Comparable<T>> BlockProperty blockProperty(Property<T> property) {
        return new BlockProperty(property.getName(),
                property.getPossibleValues().stream().map(property::getName).toList());
    }

    private static List<Entity> entities(boolean localized) {
        return BuiltInRegistries.ENTITY_TYPE.entrySet().stream().map(entry -> {
            var id = entry.getKey().location();
            var type = entry.getValue();
            String name = localized ? type.getDescription().getString() : type.getDescriptionId();
            return new Entity(id.toString(), name, id.getNamespace(), type.getCategory().getName(),
                    type.getWidth(), type.getHeight());
        }).sorted(Comparator.comparing(Entity::id)).toList();
    }

    private static List<Loot> lootTables(MinecraftServer server) {
        if (server == null) {
            return List.of();
        }
        var registries = server.reloadableRegistries().get();
        var ops = registries.createSerializationContext(JsonOps.INSTANCE);
        return registries.registry(Registries.LOOT_TABLE).stream().flatMap(registry -> registry.entrySet().stream())
                .map(entry -> lootTable(entry.getKey().location(), entry.getValue(), ops))
                .filter(Objects::nonNull).sorted(Comparator.comparing(Loot::id)).toList();
    }

    private static Loot lootTable(ResourceLocation id, LootTable table, RegistryOps<JsonElement> ops) {
        try {
            var encoded = LootTable.DIRECT_CODEC.encodeStart(ops, table).getOrThrow().getAsJsonObject();
            var pools = encoded.getAsJsonArray("pools");
            return new Loot(id.toString(), pools == null ? 0 : pools.size(),
                    pools == null ? List.of() : lootItems(pools).distinct().sorted().toList());
        } catch (RuntimeException error) {
            LodestoneBridge.LOGGER.debug("Could not export loot table {}", id, error);
            return null;
        }
    }

    private static Stream<String> lootItems(JsonElement value) {
        if (value.isJsonObject()) {
            var object = value.getAsJsonObject();
            String type = stringField(object, "type");
            if ("minecraft:item".equals(type) || "item".equals(type)) {
                String name = stringField(object, "name");
                var id = name == null ? null : ResourceLocation.tryParse(name);
                return id != null && BuiltInRegistries.ITEM.containsKey(id)
                        ? Stream.of(id.toString()) : Stream.empty();
            }
        }
        return children(value).flatMap(BridgeSnapshot::lootItems);
    }

    private static List<VillagerTrade> captureVillagerTrades() {
        var trades = new ArrayList<VillagerTrade>();
        VillagerTrades.TRADES.forEach((profession, levels) -> {
            var id = BuiltInRegistries.VILLAGER_PROFESSION.getKey(profession);
            if (id != null) {
                levels.forEach((level, listings) -> {
                    var offers = new ArrayList<TradeOffer>();
                    for (var listing : listings) {
                        var offer = sampleOffer(listing);
                        if (offer != null) {
                            offers.add(offer);
                        }
                    }
                    trades.add(new VillagerTrade(id.toString(), level, listings.length, offers));
                });
            }
        });
        return trades.stream().sorted(Comparator.comparing(VillagerTrade::profession)
                .thenComparingInt(VillagerTrade::level)).toList();
    }

    private static TradeOffer sampleOffer(VillagerTrades.ItemListing listing) {
        // Only these vanilla factories can make offers without a trader or a level.
        if (listing == null || (listing.getClass() != VillagerTrades.EmeraldForItems.class
                && listing.getClass() != VillagerTrades.SuspiciousStewForEmerald.class)) {
            return null;
        }
        try {
            var offer = listing.getOffer(null, RandomSource.create(0));
            if (offer == null) {
                return null;
            }
            var costB = offer.getCostB();
            return new TradeOffer(stackResult(offer.getBaseCostA()), costB.isEmpty() ? null : stackResult(costB),
                    stackResult(offer.getResult()));
        } catch (RuntimeException error) {
            LodestoneBridge.LOGGER.debug("Could not sample villager trade", error);
            return null;
        }
    }

    private static Result stackResult(ItemStack stack) {
        return new Result(itemId(stack), stack.getCount());
    }

    private static Worldgen worldgen(MinecraftServer server) {
        if (server == null) {
            return new Worldgen(List.of(), List.of(), List.of(), List.of());
        }
        var registries = server.registryAccess();
        var dimensions = registryIds(registries, Registries.DIMENSION);
        if (dimensions.isEmpty()) {
            dimensions = server.levelKeys().stream().map(key -> key.location().toString()).sorted().toList();
        }
        return new Worldgen(registryIds(registries, Registries.BIOME), registryIds(registries, Registries.STRUCTURE),
                registryIds(registries, Registries.PLACED_FEATURE), dimensions);
    }

    private static <T> List<String> registryIds(RegistryAccess registries, ResourceKey<Registry<T>> key) {
        return registries.registry(key).stream().flatMap(registry -> registry.keySet().stream())
                .map(ResourceLocation::toString).sorted().toList();
    }

    private static <T> void addTags(List<Tag> tags, Registry<T> registry) {
        registry.getTags().map(pair -> new Tag(pair.getFirst().location().toString(),
                registry.key().location().toString(), pair.getSecond().stream()
                .map(holder -> registry.getKey(holder.value()).toString()).sorted().toList()))
                .sorted(Comparator.comparing(Tag::id)).forEach(tags::add);
    }

    private static Recipe recipe(RecipeHolder<?> holder, MinecraftServer server, RegistryOps<JsonElement> ops) {
        var recipe = holder.value();
        ItemStack result = recipe.getResultItem(server.registryAccess());
        var slots = new ArrayList<Map<String, String>>();
        for (Ingredient ingredient : recipe.getIngredients()) {
            slots.add(ingredient(ingredient, ops));
        }
        var ingredients = slots.stream().filter(Objects::nonNull).toList();
        Result output = new Result(itemId(result), result.getCount());
        if (ingredients.isEmpty() || result.isEmpty()) {
            var encoded = encode(net.minecraft.world.item.crafting.Recipe.CODEC, ops, recipe);
            if (encoded != null && ingredients.isEmpty()) {
                if (recipe instanceof SmithingRecipe && encoded.isJsonObject()) {
                    var object = encoded.getAsJsonObject();
                    ingredients = SMITHING_FIELDS.stream().map(object::get).filter(Objects::nonNull)
                            .flatMap(slot -> encodedIngredients(slot).limit(1)).toList();
                } else {
                    ingredients = fields(encoded, INGREDIENT_FIELDS)
                            .flatMap(BridgeSnapshot::encodedIngredients).toList();
                }
            }
            if (encoded != null && result.isEmpty()) {
                output = fields(encoded, RESULT_FIELDS).flatMap(BridgeSnapshot::encodedResults)
                        .findFirst().orElse(output);
            }
        }
        var shaped = recipe instanceof ShapedRecipe shape ? shape : null;
        var cooking = recipe instanceof AbstractCookingRecipe cookingRecipe ? cookingRecipe : null;
        return new Recipe(holder.id().toString(), BuiltInRegistries.RECIPE_TYPE.getKey(recipe.getType()).toString(),
                shaped == null ? null : shaped.getWidth(), shaped == null ? null : shaped.getHeight(),
                ingredients, shaped == null ? null : slots, output,
                cooking == null ? null : cooking.getCookingTime(), cooking == null ? null : cooking.getExperience());
    }

    private static <T> JsonElement encode(Encoder<T> encoder, RegistryOps<JsonElement> ops, T value) {
        try {
            return encoder.encodeStart(ops, value).result().orElse(null);
        } catch (RuntimeException error) {
            return null;
        }
    }

    private static Stream<JsonElement> fields(JsonElement value, Set<String> names) {
        if (value.isJsonObject()) {
            return value.getAsJsonObject().entrySet().stream().flatMap(entry -> names.contains(entry.getKey())
                    ? Stream.of(entry.getValue()) : fields(entry.getValue(), names));
        }
        return children(value).flatMap(child -> fields(child, names));
    }

    private static Stream<JsonElement> children(JsonElement value) {
        if (value.isJsonObject()) {
            return value.getAsJsonObject().asMap().values().stream();
        }
        return value.isJsonArray() ? value.getAsJsonArray().asList().stream() : Stream.empty();
    }

    private static Stream<Map<String, String>> encodedIngredients(JsonElement value) {
        if (value.isJsonObject()) {
            var ingredient = itemOrTag(value.getAsJsonObject());
            if (ingredient != null) {
                return Stream.of(ingredient);
            }
        }
        return children(value).flatMap(BridgeSnapshot::encodedIngredients);
    }

    private static Stream<Result> encodedResults(JsonElement value) {
        if (value.isJsonObject()) {
            var object = value.getAsJsonObject();
            String item = stringField(object, "id");
            if (item == null) {
                item = stringField(object, "item");
            }
            if (item != null) {
                var count = object.get("count");
                if (count == null) {
                    return Stream.of(new Result(item, 1));
                }
                if (count.isJsonPrimitive() && count.getAsJsonPrimitive().isNumber()) {
                    try {
                        return Stream.of(new Result(item, count.getAsBigDecimal().intValueExact()));
                    } catch (ArithmeticException | NumberFormatException error) {
                        return Stream.empty();
                    }
                }
            }
        }
        return children(value).flatMap(BridgeSnapshot::encodedResults);
    }

    private static String stringField(JsonObject object, String key) {
        var value = object.get(key);
        if (value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isString()) {
            return value.getAsString();
        }
        return null;
    }

    private static Map<String, String> itemOrTag(JsonObject object) {
        String item = stringField(object, "item");
        if (item != null) {
            return Map.of("item", item);
        }
        String tag = stringField(object, "tag");
        return tag == null ? null : Map.of("tag", tag);
    }

    private static Map<String, String> ingredient(Ingredient ingredient, RegistryOps<JsonElement> ops) {
        if (ingredient.isEmpty()) {
            return null;
        }
        var encoded = encode(Ingredient.CODEC, ops, ingredient);
        if (encoded != null && encoded.isJsonArray() && !encoded.getAsJsonArray().isEmpty()) {
            encoded = encoded.getAsJsonArray().get(0);
        }
        if (encoded != null && encoded.isJsonObject()) {
            var itemOrTag = itemOrTag(encoded.getAsJsonObject());
            if (itemOrTag != null) {
                return itemOrTag;
            }
        }
        ItemStack[] choices = ingredient.getItems();
        return choices.length == 0 ? null : Map.of("item", itemId(choices[0]));
    }

    private static String itemId(ItemStack stack) {
        return BuiltInRegistries.ITEM.getKey(stack.getItem()).toString();
    }
}
