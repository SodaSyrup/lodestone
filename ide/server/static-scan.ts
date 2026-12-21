import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { PROTOCOL_VERSION } from "@lodestone/protocol";
import type {
  BlockEntry, ItemEntry, LootTableEntry, ModEntry, RecipeEntry, RecipeIngredient,
  Snapshot, TagEntry, WorkspaceConfig, WorldgenSummary,
} from "@lodestone/protocol";
import { readArchive, workspaceResourceLayers } from "./assets";
import { object, string } from "./local-json";
import { normalizeModId, readPakkuPack, versionFromFileName } from "./pakku";

type ReadEntry = (path: string) => Buffer | undefined;

function json(read: ReadEntry, path: string) {
  try {
    const bytes = read(path);
    return bytes ? object(JSON.parse(bytes.toString("utf8"))) : undefined;
  } catch {
    return undefined;
  }
}

function children(path: string) {
  try {
    return readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

function* files(root: string, prefix: string): Generator<string> {
  for (const entry of children(join(root, prefix))) {
    const relative = prefix ? prefix + "/" + entry.name : entry.name;
    if (entry.isDirectory()) yield* files(root, relative);
    else if (entry.isFile()) yield relative;
  }
}

function readFile(path: string) {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function resourceId(value: unknown) {
  const id = string(value);
  if (!id || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(id)) return;
  return id.includes(":") ? id : `minecraft:${id}`;
}

function ingredients(value: unknown): RecipeIngredient[] {
  if (Array.isArray(value)) return value.flatMap(ingredients);
  const fields = object(value);
  const raw = string(value);
  const tag = resourceId(fields.tag ?? (raw?.startsWith("#") ? raw.slice(1) : undefined));
  if (tag) return [{ tag }];
  const item = resourceId(fields.item ?? fields.id ?? value);
  return item ? [{ item }] : [];
}

function recipe(id: string, data: Record<string, unknown>): RecipeEntry | undefined {
  const type = resourceId(data.type);
  const output = data.result ?? data.output ?? list(data.results).find((value) => {
    const result = object(value);
    return resourceId(result.id ?? result.item ?? value);
  });
  const result = object(output);
  const item = resourceId(result.id ?? result.item ?? output);
  if (!type) return;
  const entry: RecipeEntry = { id, type, ingredients: [],
    result: item ? { item, count: typeof result.count === "number" ? result.count : 1 } : null };
  switch (type) {
    case "create:mechanical_crafting":
    case "minecraft:crafting_shaped": {
      const pattern = list(data.pattern).flatMap((row) => typeof row === "string" ? [row] : []);
      const key = object(data.key);
      const width = Math.max(0, ...pattern.map((row) => row.length));
      const slots = pattern.flatMap((row) => Array.from({ length: width }, (_, index) => ingredients(key[row[index]])));
      entry.width = width;
      entry.height = pattern.length;
      entry.grid = slots.map((choices) => choices[0] ?? null);
      entry.ingredients = slots.flat();
      break;
    }
    case "minecraft:smelting":
    case "minecraft:blasting":
    case "minecraft:smoking":
    case "minecraft:campfire_cooking":
      entry.ingredients = ingredients(data.ingredient);
      if (typeof data.cookingtime === "number") entry.cookingTime = data.cookingtime;
      if (typeof data.experience === "number") entry.experience = data.experience;
      break;
    case "minecraft:smithing_transform":
    case "minecraft:smithing_trim":
      entry.ingredients = ingredients([data.template, data.base, data.addition]);
      break;
    default:
      entry.ingredients = ingredients(data.ingredients ?? data.input ?? data.ingredient);
  }
  return entry;
}

function block(id: string, modId: string, data: Record<string, unknown>): BlockEntry {
  const values = new Map<string, Set<string>>();
  const defaultState: Record<string, string> = Object.create(null);
  function add(name: string, condition: unknown) {
    if (typeof condition !== "string" && typeof condition !== "boolean" && typeof condition !== "number") return;
    const options = String(condition).split("|").filter(Boolean);
    const property = values.get(name) ?? new Set<string>();
    for (const option of options) property.add(option);
    if (!property.size) return;
    values.set(name, property);
    defaultState[name] ??= options[0];
  }
  function when(condition: unknown) {
    for (const [name, value] of Object.entries(object(condition))) {
      if (name === "AND" || name === "OR") list(value).forEach(when);
      else add(name, value);
    }
  }
  for (const variant of Object.keys(object(data.variants))) {
    for (const assignment of variant.split(",")) {
      const [name, value] = assignment.split("=");
      add(name, value);
    }
  }
  for (const part of list(data.multipart)) when(object(part).when);
  return { id, modId, name: id, defaultState,
    properties: [...values].map(([name, choices]) => ({ name, values: [...choices] })) };
}

function lootItems(value: unknown, items: Set<string>) {
  for (const raw of list(value)) {
    const entry = object(raw);
    if (entry.type === "minecraft:item" || entry.type === "item") {
      const item = resourceId(entry.name);
      if (item) items.add(item);
    }
    lootItems(entry.children, items);
  }
}

function jarMods(file: string, read: ReadEntry, minecraftVersion: string): ModEntry[] {
  const fabric = json(read, "fabric.mod.json");
  const fabricId = string(fabric?.id);
  if (fabricId) {
    const dependencies = Object.entries(object(fabric?.depends)).map(([id, version]) => ({ id, version: string(version) }));
    const environment = string(fabric?.environment);
    return [{ id: fabricId, name: string(fabric?.name) ?? fabricId, jarFile: file,
      version: string(fabric?.version), dependencies, side: environment === "*" ? "both" : environment,
      isLibrary: string(fabric?.type) === "library" }];
  }
  const bytes = read("META-INF/neoforge.mods.toml") ?? read("META-INF/mods.toml");
  if (!bytes) return [];
  try {
    const metadata = object(Bun.TOML.parse(bytes.toString("utf8")));
    return list(metadata.mods).flatMap((raw) => {
      const mod = object(raw);
      const id = string(mod.modId);
      if (!id) return [];
      const dependencies = list(object(metadata.dependencies)[id]).flatMap((raw) => {
        const dependency = object(raw);
        const id = string(dependency.modId);
        if (!id || dependency.type === "incompatible" || dependency.type === "discouraged") return [];
        return [{ id, version: string(dependency.versionRange),
          required: dependency.type !== "optional" && dependency.mandatory !== false }];
      });
      const version = mod.version === "${file.jarVersion}"
        ? read("META-INF/MANIFEST.MF")?.toString("utf8").match(/^Implementation-Version:[ \t]*(.+)$/mi)?.[1].trim()
        : string(mod.version);
      return [{ id, jarFile: file, name: string(mod.displayName) ?? id, dependencies,
        version: version ?? versionFromFileName(file, [minecraftVersion]) }];
    });
  } catch {
    return [];
  }
}

export function scanWorkspaceSnapshot(workspace: WorkspaceConfig): Snapshot {
  const { packPath, instancePath, minecraftJarPath } = workspace;
  const pack = readPakkuPack(packPath ?? instancePath);
  const items = new Map<string, ItemEntry>();
  const blocks = new Map<string, BlockEntry>();
  const recipes = new Map<string, RecipeEntry>();
  const tags = new Map<string, TagEntry>();
  const lootTables = new Map<string, LootTableEntry>();
  const language = new Map<string, string>();
  const world = {
    biomes: new Set<string>(), dimensions: new Set<string>(),
    structures: new Set<string>(), placedFeatures: new Set<string>(),
  };
  const mods = new Map<string, ModEntry>(pack.mods.map((mod) => [mod.id, {
    ...mod, name: mod.name ?? mod.id, dependencies: mod.dependencies?.map((id) => ({ id })),
  }]));
  const aliases = new Map(pack.aliases);
  let minecraftVersion = pack.minecraftVersion;

  function scan(names: Iterable<string>, read: ReadEntry) {
    for (const path of names) {
      const asset = /^assets\/([\w.-]+)\/(lang|models\/item|blockstates)\/(.+)\.json$/.exec(path);
      if (asset) {
        const [, ns, kind, name] = asset;
        const id = `${ns}:${name}`;
        if (kind === "models/item") items.set(id, { id, name: id, modId: ns, maxStackSize: 64 });
        else if (kind === "blockstates") {
          const data = json(read, path);
          if (data) blocks.set(id, block(id, ns, data));
        } else if (name === "en_us") {
          for (const [key, value] of Object.entries(json(read, path) ?? {})) {
            if (typeof value === "string") language.set(key, value);
          }
        }
        continue;
      }

      const resource = /^data\/([\w.-]+)\/(recipes?|tags\/(?:items?|blocks?)|loot_tables?|worldgen\/(?:biome|structure|placed_feature)|dimension)\/(.+)\.json$/.exec(path);
      if (!resource) continue;
      const [, ns, kind, name] = resource;
      const id = `${ns}:${name}`;
      const worldKind = worldgenKind[kind];
      if (worldKind && Object.hasOwn(world, worldKind)) {
        world[worldKind].add(id);
        continue;
      }
      const data = json(read, path);
      if (!data) continue;
      if (kind.startsWith("recipe")) {
        const entry = recipe(id, data);
        if (entry) recipes.set(id, entry);
      } else if (kind.startsWith("tags/")) {
        const registry = kind.startsWith("tags/item") ? "minecraft:item" : "minecraft:block";
        const key = `${id}|${registry}`;
        const entries = list(data.values).flatMap((value) => {
          const raw = string(value) ?? string(object(value).id);
          const isTag = raw?.startsWith("#");
          const id = resourceId(isTag ? raw?.slice(1) : raw);
          return id ? [isTag ? `#${id}` : id] : [];
        });
        const previous = data.replace === true ? [] : tags.get(key)?.entries ?? [];
        tags.set(key, { id, registry, entries: [...new Set([...previous, ...entries])] });
      } else {
        const itemIds = new Set<string>();
        const pools = list(data.pools);
        for (const pool of pools) lootItems(object(pool).entries, itemIds);
        lootTables.set(id, { id, poolsCount: pools.length, itemIds: [...itemIds] });
      }
    }
  }

  const layers = workspaceResourceLayers(workspace);
  if (minecraftJarPath) readArchive(minecraftJarPath, (names, read) => {
    const version = json(read, "version.json");
    minecraftVersion ??= string(version?.id) ?? string(version?.name)
      ?? basename(minecraftJarPath).match(/\d+\.\d+(?:\.\d+)?/)?.[0];
    scan(names, read);
  });
  if (instancePath) {
    const dir = join(instancePath, "mods");
    for (const file of children(dir).reverse()) {
      if (!/\.jar$/i.test(file.name) || (!file.isFile() && !file.isSymbolicLink())) continue;
      readArchive(join(dir, file.name), (names, read) => {
        const local = jarMods(file.name, read, minecraftVersion ?? "");
        const locked = pack.jarProjects.get(file.name.toLowerCase());
        const matched = local.some((mod) => aliases.get(normalizeModId(mod.id)) === locked);
        for (const [index, mod] of local.entries()) {
          const alias = normalizeModId(mod.id);
          const id = aliases.get(alias) ?? (!matched && index === 0 ? locked : undefined) ?? mod.id;
          aliases.set(alias, id);
          const previous = mods.get(id);
          mods.set(id, { ...mod, id, version: mod.version ?? previous?.version,
            side: previous?.side ?? mod.side, source: previous?.source,
            dependencies: [...(previous?.dependencies ?? []), ...(mod.dependencies ?? [])] });
        }
        scan(names, read);
      });
    }
  }
  // Later sources override earlier entries and translation keys.
  for (const { path, archive, assets, data } of layers.reverse()) {
    if (archive) {
      readArchive(path, (names, read) => {
        scan([...names].filter((name) =>
          (assets && name.startsWith("assets/")) || (data && name.startsWith("data/"))), read);
      });
    } else {
      const read = (name: string) => readFile(join(path, name));
      if (assets) scan(files(path, "assets"), read);
      if (data) scan(files(path, "data"), read);
    }
  }

  for (const entry of [...items.values(), ...blocks.values()]) {
    const key = entry.id.replace(":", ".").replaceAll("/", ".");
    const label = entry.id.split(":")[1].replace(/[_/]/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
    const blockName = language.get(`block.${key}`);
    entry.name = ("maxStackSize" in entry ? language.get(`item.${key}`) ?? blockName : blockName) ?? label;
    const namespace = entry.modId!;
    entry.modId = aliases.get(normalizeModId(namespace)) ?? namespace;
  }
  for (const mod of mods.values()) {
    const dependencies = new Map<string, NonNullable<ModEntry["dependencies"]>[number]>();
    for (const dependency of mod.dependencies ?? []) {
      const id = aliases.get(normalizeModId(dependency.id)) ?? dependency.id;
      const previous = dependencies.get(id);
      if (id !== mod.id) dependencies.set(id, { ...dependency, id, version: dependency.version ?? previous?.version,
        required: previous ? previous.required !== false || dependency.required !== false : dependency.required });
    }
    mod.dependencies = [...dependencies.values()];
  }

  return {
    metadata: {
      id: `workspace-${createHash("sha256").update(resolve(packPath ?? instancePath ?? ".")).digest("hex").slice(0, 24)}`,
      protocolVersion: PROTOCOL_VERSION, capturedAt: new Date().toISOString(),
      versionLabel: pack.version ?? "working", minecraftVersion: minecraftVersion ?? "unknown", loader: pack.loader,
    },
    mods: [...mods.values()], items: [...items.values()], blocks: [...blocks.values()], recipes: [...recipes.values()],
    tags: [...tags.values()], lootTables: [...lootTables.values()], configSpecs: [],
    worldgen: { biomes: [...world.biomes], dimensions: [...world.dimensions],
      structures: [...world.structures], placedFeatures: [...world.placedFeatures] },
  };
}

const worldgenKind: Partial<Record<string, keyof WorldgenSummary>> = {
  "worldgen/biome": "biomes",
  "worldgen/structure": "structures",
  "worldgen/placed_feature": "placedFeatures",
  dimension: "dimensions",
};
