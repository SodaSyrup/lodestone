import { PROTOCOL_VERSION, type ModEntry, type PendingChange, type RecipeEntry, type RecipeIngredient, type Snapshot } from "@lodestone/protocol";
import { classifyReloadScope } from "./reload-scope";

const item = (id: string, name: string, maxStackSize = 64, tooltip?: string[]) =>
  ({ id, name, maxStackSize, modId: id.split(":")[0], tooltip });
const ingredient = (id: string): RecipeIngredient => id.startsWith("#") ? { tag: id.slice(1) } : { item: id };
const tag = (id: string, ...entries: string[]) => ({ id, registry: "minecraft:item", entries });

function recipe(id: string, type: string, inputs: string[], result: string, count = 1): RecipeEntry {
  return { id, type: `minecraft:${type}`, ingredients: inputs.map(ingredient), result: { item: result, count } };
}

function crafting(id: string, result: string, count: number, rows: (string | null)[][]): RecipeEntry {
  const grid = rows.flat().map((id) => id ? ingredient(id) : null);
  return {
    ...recipe(id, "crafting_shaped", [], result, count),
    width: rows[0].length, height: rows.length, grid, ingredients: grid.filter((slot) => slot !== null),
  };
}

const commonItems = [
  item("minecraft:oak_log", "Oak Log"), item("minecraft:birch_log", "Birch Log"),
  item("minecraft:oak_planks", "Oak Planks"), item("minecraft:birch_planks", "Birch Planks"),
  item("minecraft:stick", "Stick"), item("minecraft:crafting_table", "Crafting Table"),
  item("minecraft:raw_copper", "Raw Copper"), item("minecraft:copper_ingot", "Copper Ingot"),
  item("minecraft:iron_ingot", "Iron Ingot"), item("minecraft:redstone", "Redstone Dust"),
  item("minecraft:quartz", "Nether Quartz"), item("minecraft:diamond_pickaxe", "Diamond Pickaxe", 1),
  item("minecraft:netherite_pickaxe", "Netherite Pickaxe", 1),
  item("minecraft:netherite_ingot", "Netherite Ingot"),
  item("minecraft:netherite_upgrade_smithing_template", "Netherite Upgrade"),
  item("create:andesite_alloy", "Andesite Alloy"), item("create:cogwheel", "Cogwheel"),
  item("create:shaft", "Shaft"),
];
const planks = "#minecraft:planks";
const copper = "minecraft:copper_ingot";
const redstone = "minecraft:redstone";
const iron = "minecraft:iron_ingot";
const commonTags = [
  tag("minecraft:logs", "minecraft:oak_log", "minecraft:birch_log"),
  tag("minecraft:planks", "minecraft:oak_planks", "minecraft:birch_planks"),
  tag("c:ingots/copper", copper),
];
const commonRecipes = [
  recipe("minecraft:oak_planks", "crafting_shapeless", ["minecraft:oak_log"], "minecraft:oak_planks", 4),
  recipe("minecraft:birch_planks", "crafting_shapeless", ["minecraft:birch_log"], "minecraft:birch_planks", 4),
  crafting("minecraft:stick", "minecraft:stick", 4, [[planks], [planks]]),
  crafting("minecraft:crafting_table", "minecraft:crafting_table", 1, [[planks, planks], [planks, planks]]),
  { ...recipe("minecraft:copper_ingot", "smelting", ["minecraft:raw_copper"], copper),
    cookingTime: 200, experience: 0.7 },
  { ...recipe("minecraft:copper_ingot_from_blasting", "blasting", ["minecraft:raw_copper"], copper),
    cookingTime: 100, experience: 0.7 },
  recipe("minecraft:netherite_pickaxe_smithing", "smithing_transform", [
    "minecraft:netherite_upgrade_smithing_template", "minecraft:diamond_pickaxe", "minecraft:netherite_ingot",
  ], "minecraft:netherite_pickaxe"),
  recipe("create:andesite_alloy", "crafting_shapeless", ["#c:stones/andesite", iron], "create:andesite_alloy"),
  recipe("create:cogwheel", "crafting_shapeless", ["create:shaft", planks], "create:cogwheel"),
];

export const sampleMods: ModEntry[] = [
  { id: "minecraft", name: "Minecraft", version: "1.21.1", side: "both" },
  { id: "neoforge", name: "NeoForge", version: "21.1", side: "both" },
  { id: "create", name: "Create", version: "6.0.0", side: "both", source: "Modrinth",
    dependencies: [{ id: "flywheel" }, { id: "neoforge" }] },
  { id: "flywheel", name: "Flywheel", version: "1.0", side: "client", isLibrary: true },
  { id: "kubejs", name: "KubeJS", version: "2101.7", side: "both",
    dependencies: [{ id: "rhino" }, { id: "architectury" }] },
  { id: "rhino", name: "Rhino", version: "2101.2", side: "both", isLibrary: true },
  { id: "architectury", name: "Architectury API", version: "13.0", side: "both", isLibrary: true },
  { id: "cloth_config", name: "Cloth Config API", version: "15.0", side: "client", isLibrary: true },
];

const baseline: Snapshot = {
  metadata: {
    id: "sample-0.13.0", protocolVersion: PROTOCOL_VERSION, versionLabel: "0.13.0", frozen: true,
    capturedAt: "2025-01-01T00:00:00.000Z", minecraftVersion: "1.21.1", loader: "neoforge",
  },
  items: [...commonItems, item("kubejs:copper_wire", "Copper Wire"),
    item("kubejs:control_circuit", "Control Circuit", 16, ["Controls basic machines."])],
  tags: [...commonTags, tag("c:wires", "kubejs:copper_wire"), tag("kubejs:circuit_parts", redstone, "kubejs:copper_wire")],
  recipes: [...commonRecipes,
    recipe("kubejs:copper_wire", "crafting_shapeless", [copper], "kubejs:copper_wire", 2),
    crafting("kubejs:control_circuit", "kubejs:control_circuit", 1, [
      [null, redstone, null], [copper, iron, copper], [null, redstone, null],
    ]),
  ],
  mods: sampleMods,
  blocks: [
    { id: "minecraft:oak_log", name: "Oak Log", defaultState: { axis: "y" }, properties: [{ name: "axis", values: ["x", "y", "z"] }] },
    { id: "minecraft:furnace", name: "Furnace", defaultState: { facing: "north", lit: "false" }, properties: [
      { name: "facing", values: ["north", "east", "south", "west"] },
      { name: "lit", values: ["true", "false"] },
    ] },
    { id: "create:shaft", name: "Shaft", defaultState: { axis: "y", waterlogged: "false" }, properties: [
      { name: "axis", values: ["x", "y", "z"] },
      { name: "waterlogged", values: ["true", "false"] },
    ] },
  ],
  entities: [
    { id: "minecraft:zombie", name: "Zombie", category: "monster", width: 0.6, height: 1.95 },
    { id: "minecraft:cow", name: "Cow", category: "creature", width: 0.9, height: 1.4 },
    { id: "minecraft:villager", name: "Villager", category: "misc", width: 0.6, height: 1.95 },
  ],
  lootTables: [
    { id: "minecraft:chests/stronghold_library", poolsCount: 2, itemIds: ["minecraft:book", "minecraft:paper"] },
    { id: "minecraft:blocks/oak_log", poolsCount: 1, itemIds: ["minecraft:oak_log"] },
  ],
  villagerTrades: [
    { profession: "minecraft:mason", level: 1, listingCount: 2, sampleOffers: [{
      costA: { item: "minecraft:clay_ball", count: 10 }, result: { item: "minecraft:emerald", count: 1 },
    }] },
  ],
  worldgen: {
    biomes: ["minecraft:plains", "minecraft:grove"], dimensions: ["minecraft:overworld", "minecraft:the_nether"],
    structures: ["minecraft:stronghold", "minecraft:village_plains"], placedFeatures: ["minecraft:ore_copper_large"],
  },
  configSpecs: [
    { modId: "create", file: "create-server.toml", key: "kinetics.maxRotationSpeed", defaultValue: 256,
      comment: "Maximum speed in RPM.", range: { min: 1, max: 4096 }, reloadScope: "WORLD_RESTART",
      requiresWorldRestart: true, requiresGameRestart: false },
    { modId: "kubejs", file: "kubejs-common.toml", key: "debug", defaultValue: false,
      reloadScope: "GAME_RESTART", requiresWorldRestart: false, requiresGameRestart: true },
  ],
};

const working: Snapshot = {
  ...baseline,
  metadata: {
    ...baseline.metadata, id: "sample-0.14.0-dev", versionLabel: "0.14.0-dev", frozen: false,
    parentSnapshotId: baseline.metadata.id, capturedAt: "2025-02-01T00:00:00.000Z",
  },
  items: [...commonItems, item("kubejs:etched_board", "Etched Board", 64, ["Used to make control circuits."]),
    item("kubejs:control_circuit", "Control Circuit", 64, ["Controls basic machines.", "Fits in a standard component slot."])],
  tags: [...commonTags, tag("c:circuit_boards", "kubejs:etched_board"),
    tag("kubejs:circuit_parts", redstone, "kubejs:etched_board", "minecraft:quartz")],
  recipes: [...commonRecipes,
    { ...recipe("kubejs:etched_board", "smelting", [copper], "kubejs:etched_board"),
      cookingTime: 200, experience: 0.1 },
    { ...recipe("kubejs:etched_board_pressing", "crafting_shapeless", [copper, "create:cogwheel"], "kubejs:etched_board"),
      type: "create:pressing" },
    crafting("kubejs:control_circuit", "kubejs:control_circuit", 2, [
      [redstone, "minecraft:quartz", redstone], [null, "#c:circuit_boards", null], [null, iron, null],
    ]),
  ],
  mods: [...sampleMods.filter(({ id }) => id !== "cloth_config").map((mod) =>
    mod.id === "create" ? { ...mod, version: "6.0.4" } : mod),
    { id: "jei", name: "Just Enough Items", version: "19.21.0", side: "client", source: "Modrinth" }],
  configSpecs: baseline.configSpecs.map((entry) => entry.modId === "create"
    ? { ...entry, liveValue: 192 } : { ...entry, liveValue: true }),
};

export const sampleSnapshots = [baseline, working];

const samplePaths = [
  "resourcepacks/example/assets/minecraft/lang/en_us.json",
  "datapacks/example/data/example/recipe/stick.json",
  "datapacks/example/data/example/worldgen/biome/grove.json",
  "kubejs/startup_scripts/items.js",
];

export const sampleChanges: PendingChange[] = samplePaths.flatMap((path) => {
  const scope = classifyReloadScope(path);
  return scope ? [{ path, scope }] : [];
});
