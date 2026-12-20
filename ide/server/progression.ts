import type { ProgressionGraph, RecipeEntry, Snapshot } from "@lodestone/protocol";

const stations: Record<string, string> = {
  "minecraft:smelting": "Furnace",
  "minecraft:blasting": "Blast Furnace",
  "minecraft:smoking": "Smoker",
  "minecraft:campfire_cooking": "Campfire",
  "minecraft:stonecutting": "Stonecutter",
};

function workstation(recipe: RecipeEntry) {
  if (recipe.type.startsWith("minecraft:crafting")) return "Crafting";
  if (recipe.type.startsWith("minecraft:smithing")) return "Smithing Table";
  return stations[recipe.type] ?? recipe.type.replaceAll("_", " ");
}

export function progression(snapshot: Snapshot): ProgressionGraph {
  const items = new Set(snapshot.items.map(({ id }) => id));
  const tags = new Map(snapshot.tags.filter(({ registry }) => registry === "minecraft:item").map(({ id, entries }) => [id, entries]));
  const tagCache = new Map<string, string[]>();
  function tagMembers(id: string) {
    const cached = tagCache.get(id);
    if (cached) return cached;
    const pending = [id];
    const seen = new Set<string>();
    const members = new Set<string>();
    for (const tag of pending) {
      if (seen.has(tag)) continue;
      seen.add(tag);
      for (const entry of tags.get(tag) ?? []) {
        if (entry.startsWith("#")) pending.push(entry.slice(1));
        else if (items.has(entry)) members.add(entry);
      }
    }
    const result = [...members];
    tagCache.set(id, result);
    return result;
  }

  const paths = snapshot.recipes.filter(({ result }) => items.has(result.item)).map((recipe) => {
    const inputs = recipe.grid?.filter((slot) => slot !== null) ?? recipe.ingredients;
    const options = inputs.map((input) => "tag" in input ? tagMembers(input.tag.replace(/^#/, ""))
      : items.has(input.item) ? [input.item] : []);
    return { recipe, options, station: workstation(recipe), depth: null as number | null };
  });
  const compound = new Set(paths.map(({ recipe }) => recipe.result.item));
  const consumers = new Map<string, (() => void)[]>();
  const depths = new Map<string, number>();
  const tiers: string[][] = [[...items].filter((id) => !compound.has(id))];
  let depth = 0;
  function enqueue(id: string, tier: number) {
    (tiers[tier] ??= []).push(id);
  }
  for (const path of paths) {
    if (!path.options.length) {
      path.depth = 1;
      enqueue(path.recipe.result.item, 1);
    }
    let remaining = path.options.length;
    for (const options of path.options) {
      let complete = false;
      function settle() {
        if (complete) return;
        complete = true;
        if (--remaining === 0) {
          path.depth = depth + 1;
          enqueue(path.recipe.result.item, path.depth);
        }
      }
      for (const id of options) {
        const callbacks = consumers.get(id) ?? [];
        callbacks.push(settle);
        consumers.set(id, callbacks);
      }
    }
  }
  for (; depth < tiers.length; depth++) {
    for (const id of tiers[depth] ?? []) {
      if (depths.has(id)) continue;
      depths.set(id, depth);
      for (const settle of consumers.get(id) ?? []) settle();
    }
  }

  const outputs = new Map<string, typeof paths>();
  const edges: ProgressionGraph["edges"] = [];
  const used = new Set<string>();
  for (const path of paths) {
    const { recipe, station, options } = path;
    const to = recipe.result.item;
    const routes = outputs.get(to) ?? [];
    routes.push(path);
    outputs.set(to, routes);
    const sources = new Set(options.flat());
    if (path.depth !== null) for (const id of sources) {
      if (id !== to && depths.has(id)) used.add(id);
    }
    for (const from of sources) if (from !== to) edges.push({ from, to, recipeId: recipe.id,
      recipeType: recipe.type, workstation: station,
      alternative: path.depth !== depths.get(to) || (depths.get(from) ?? Infinity) >= (path.depth ?? Infinity) });
  }
  return { edges, nodes: snapshot.items.map((item) => {
    const routes = outputs.get(item.id) ?? [];
    const depth = depths.get(item.id) ?? null;
    const independent = new Map<string, boolean>();
    function availableWithoutOutput(id: string): boolean {
      if (id === item.id) return false;
      const cached = independent.get(id);
      if (cached !== undefined) return cached;
      const tier = depths.get(id);
      if (tier === undefined) return false;
      if (depth !== null && tier < depth) return true;
      const available = tier === 0 || (outputs.get(id) ?? []).some((route) => route.depth === tier &&
        route.options.every((options) => options.some((input) =>
          (depths.get(input) ?? Infinity) < tier && availableWithoutOutput(input))));
      independent.set(id, available);
      return available;
    }
    const slower = depth !== null && routes.some((route) => route.depth !== null && route.depth > depth &&
      route.options.every((options) => options.some(availableWithoutOutput)));
    const bypassRecipes = slower ? routes.filter((route) => route.depth === depth)
      .map(({ recipe }) => recipe.id) : [];
    return { item, depth, workstations: [...new Set(routes.map(({ station }) => station))],
      bypassRecipes, deadEnd: !used.has(item.id) && depth !== null, unobtainable: depth === null };
  }) };
}
