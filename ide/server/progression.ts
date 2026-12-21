import { PROGRESSION_EXCLUDED_ITEMS, PROGRESSION_STAGES, type EquipmentProgressionResponse,
  type ItemEntry, type EquipmentTierEntry, type ProgressionStage, type ProgressionDirection, type ProgressionEdge, type ProgressionGraph,
  type ProgressionMilestone, type RecipeIngredient, type RecipeEntry, type Snapshot } from "@lodestone/protocol";

const stations: Record<string, string> = {
  "minecraft:smelting": "Furnace",
  "minecraft:blasting": "Blast Furnace",
  "minecraft:smoking": "Smoker",
  "minecraft:campfire_cooking": "Campfire",
  "minecraft:stonecutting": "Stonecutter",
};

const starters = ["enchanting_table", "beacon", "blast_furnace", "anvil", "netherite_pickaxe",
  "brewing_stand", "ender_chest"].map((id) => "minecraft:" + id);
const decorative = /(?:slab|stairs|wall|fence|sign|carpet|banner|door|button|pressure_plate|pane|bricks?|tiles?|pillar|trim|potted|polished|chiseled)(?:_|$)/;

function workstation(recipe: RecipeEntry) {
  if (recipe.type.startsWith("minecraft:crafting")) return "Crafting";
  if (recipe.type.startsWith("minecraft:smithing")) return "Smithing";
  return stations[recipe.type] ?? recipe.type;
}

interface Route {
  recipe: RecipeEntry;
  output: string;
  slots: string[][];
  ingredients: string[];
  depth: number | null;
}

function ingredientSlots(recipe: RecipeEntry) {
  const inputs = recipe.grid?.filter((slot) => slot !== null) ?? recipe.ingredients;
  const dye = /^minecraft:dye_([a-z_]+)_(wool|bed|carpet)$/.exec(recipe.id);
  if (dye && recipe.type === "minecraft:crafting_shapeless" && inputs.length === 16) {
    const [, color, kind] = dye;
    const [first, ...colors] = inputs;
    // Older snapshots flatten the color alternatives in these vanilla recipes.
    if ("item" in first && first.item === `minecraft:${color}_dye` &&
        colors.every((input) => "item" in input && input.item.startsWith("minecraft:") && input.item.endsWith("_" + kind))) {
      const white = `minecraft:white_${kind}`;
      const choices = colors.sort((a, b) => Number("item" in b && b.item === white) - Number("item" in a && a.item === white));
      return [[first], choices];
    }
  }
  return inputs.map((input) => [input]);
}

function connections<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const values = map.get(key);
  if (values) values.push(value);
  else map.set(key, [value]);
}

function craftingRoutes(snapshot: Snapshot) {
  const items = new Map(snapshot.items.filter(({ id }) => !PROGRESSION_EXCLUDED_ITEMS.has(id)).map((item) => [item.id, item]));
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
    const result = [...members].sort();
    tagCache.set(id, result);
    return result;
  }

  function ingredientItems(input: RecipeIngredient) {
    return "tag" in input ? tagMembers(input.tag.replace(/^#/, "")) : items.has(input.item) ? [input.item] : [];
  }

  const outputs = new Map<string, Route[]>();
  const consumers = new Map<string, (() => void)[]>();
  const depths = new Map<string, number>();
  const drops = new Set(snapshot.lootTables?.flatMap(({ itemIds }) => itemIds));
  const tiers: string[][] = [[]];
  let depth = 0;
  function settleRoute(route: Route, tier: number) {
    route.depth = tier;
    (tiers[tier] ??= []).push(route.output);
  }

  for (const recipe of snapshot.recipes) {
    const output = recipe.result?.item;
    if (!output || !items.has(output)) continue;
    const slots = ingredientSlots(recipe).map((slot) => [...new Set(slot.flatMap(ingredientItems))]);
    const route: Route = { recipe, output, slots, ingredients: [], depth: null };
    connections(outputs, output, route);
    if (!slots.length) settleRoute(route, 1);
    let remaining = slots.length;
    for (const options of slots) {
      let settled = false;
      function settle() {
        if (settled) return;
        settled = true;
        if (--remaining === 0) settleRoute(route, depth + 1);
      }
      for (const id of options) connections(consumers, id, settle);
    }
  }

  tiers[0] = [...items.keys()].filter((id) => drops.has(id) || !outputs.has(id));
  for (; depth < tiers.length; depth++) {
    for (const id of tiers[depth]) {
      if (depths.has(id)) continue;
      depths.set(id, depth);
      for (const settle of consumers.get(id) ?? []) settle();
    }
  }

  return { items, outputs, depths, ingredientItems };
}

const materialPower = new Map([
  ["wooden", 10], ["stone", 20], ["leather", 12], ["copper", 25], ["iron", 42],
  ["chainmail", 27], ["golden", 32], ["bronze", 34], ["brass", 34], ["steel", 40],
  ["silver", 36], ["diamond", 72], ["turtle", 50], ["netherite", 90],
]);

function aggregateStats(tier: EquipmentTierEntry, items: Map<string, ItemEntry>) {
  const stat = (id?: string) => id ? items.get(id)?.stats : undefined;
  const tools = Object.values(tier.tools).map(stat);
  const armor = Object.values(tier.armor).map(stat);
  const values = (numbers: (number | undefined)[]) => numbers.filter((n): n is number => Number.isFinite(n));
  const sum = (numbers: number[]) => numbers.length ? numbers.reduce((a, b) => a + b) : undefined;
  const toolLife = values(tools.map((s) => s?.maxDamage));
  const armorLife = values(armor.map((s) => s?.maxDamage));
  tier.stats = {
    swordDamage: stat(tier.tools.sword)?.attackDamage,
    axeDamage: stat(tier.tools.axe)?.attackDamage,
    pickaxeSpeed: stat(tier.tools.pickaxe)?.miningSpeed,
    toolDurability: toolLife.length ? Math.max(...toolLife) : undefined,
    totalArmor: sum(values(armor.map((s) => s?.armor))),
    totalToughness: sum(values(armor.map((s) => s?.armorToughness))),
    armorDurability: armorLife.length ? sum(armorLife)! / armorLife.length : undefined,
  };
  tier.hasLiveStats = [...tools, ...armor].some((s) => s && Object.values(s).some(Number.isFinite));
}

const logLife = (life: number) => Math.log10(Math.max(0, life) + 1);
function metrics(s: EquipmentTierEntry["stats"]) {
  const life = s.toolDurability ?? s.armorDurability;
  return [s.swordDamage, s.axeDamage, s.pickaxeSpeed,
    s.totalArmor === undefined && s.totalToughness === undefined ? undefined : (s.totalArmor ?? 0) + 2 * (s.totalToughness ?? 0),
    life === undefined ? undefined : logLife(life)];
}

// Interpolate between vanilla values. Reserve the ends of each scale for pack extremes.
function powerScale(tiers: EquipmentTierEntry[]) {
  const anchors = [
    [4, 5, 6, 7, 8], [7, 8, 9, 9.5, 10], [2, 4, 6, 8, 9],
    [5, 8, 15, 36, 44], [59, 131, 250, 1561, 2031].map(logLife),
  ];
  const points = [0, 10, 20, 42, 72, 90, 100];
  const ranges = anchors.map((row, i) => {
    const values = tiers.flatMap(({ stats }) => metrics(stats)[i] ?? []);
    return [Math.min(0, ...values), ...row, Math.max(row[4] * 1.25, ...values)];
  });
  return (stats: EquipmentTierEntry["stats"]) => {
    const weights = [4, stats.swordDamage === undefined ? 4 : 0.5, 3, 4, 1];
    let total = 0, weight = 0;
    metrics(stats).forEach((value, i) => {
      if (value === undefined) return;
      const scale = ranges[i];
      const j = scale.findIndex((limit, index) => index > 0 && value <= limit);
      const fraction = (value - scale[j - 1]) / (scale[j] - scale[j - 1]);
      total += weights[i] * (points[j - 1] + fraction * (points[j] - points[j - 1]));
      weight += weights[i];
    });
    return weight ? Math.round(total / weight) : undefined;
  };
}

export function equipmentProgression(snapshot: Snapshot, stageOverrides: Readonly<Record<string, ProgressionStage>> = {}): EquipmentProgressionResponse {
  const { items, outputs, depths, ingredientItems } = craftingRoutes(snapshot);
  const candidates = new Map<string, EquipmentTierEntry>();
  for (const id of items.keys()) {
    const match = /^([^:]+):(.+)_([^_]+)$/.exec(id);
    if (!match) continue;
    const [, namespace, material, piece] = match;
    const tierId = `${namespace}:${material}`;
    const tier: EquipmentTierEntry = candidates.get(tierId) ?? {
      id: tierId, namespace,
      name: material.replace(/[_/-]+/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase()),
      stage: "Mid Game", autoStage: "Mid Game", stageOverridden: false,
      powerScore: 0, hasLiveStats: false, stats: {}, tools: {}, armor: {}, upgradesFrom: [], craftingDepth: 0,
    };
    switch (piece) {
      case "pickaxe": case "sword": case "axe": case "shovel": case "hoe":
        tier.tools[piece] = id;
        break;
      case "helmet": case "chestplate": case "leggings": case "boots":
        tier.armor[piece] = id;
        break;
      default:
        continue;
    }
    candidates.set(tierId, tier);
  }

  const tiers: EquipmentTierEntry[] = [];
  const pieces = new Map<string, EquipmentTierEntry>();
  for (const tier of candidates.values()) {
    const ids = [...Object.values(tier.tools), ...Object.values(tier.armor)];
    aggregateStats(tier, items);
    if (!tier.hasLiveStats && ids.length < 2 && tier.id !== "minecraft:turtle") continue;
    tiers.push(tier);
    for (const id of ids) pieces.set(id, tier);
    tier.craftingDepth = Math.max(...ids.map((id) => depths.get(id) ?? 0));
  }
  for (const [id, tier] of pieces) {
    for (const route of outputs.get(id) ?? []) {
      if (!/crafting|smithing/.test(route.recipe.type)) continue;
      const ingredients = [...route.recipe.ingredients, ...(route.recipe.grid ?? []).filter((input) => input !== null)];
      for (const input of ingredients.flatMap(ingredientItems)) {
        const base = pieces.get(input);
        if (base && base !== tier && !tier.upgradesFrom.includes(base.id)) tier.upgradesFrom.push(base.id);
      }
    }
  }

  const score = powerScale(tiers);
  for (const tier of tiers) {
    const hint = materialPower.get(tier.id.slice(tier.namespace.length + 1));
    const depth = tier.craftingDepth;
    const depthPower = Math.min(100, 10 + depth * 14);
    tier.powerScore = score(tier.stats) ?? (hint === undefined ? depthPower : Math.round(hint * 0.9 + depthPower * 0.1));
    tier.autoStage = PROGRESSION_STAGES[[15, 28, 42, 58, 72, 86, Infinity].findIndex((limit) => tier.powerScore < limit)];
    tier.stageOverridden = stageOverrides[tier.id] != null;
    tier.stage = stageOverrides[tier.id] ?? tier.autoStage;
    tier.upgradesFrom.sort();
    const knownDepth = [...Object.values(tier.tools), ...Object.values(tier.armor)].every((id) => depths.has(id));
    if (!tier.hasLiveStats || !knownDepth) continue;
    if (tier.powerScore >= 65 && depth <= 1) {
      tier.balanceFlag = "overpowered";
      tier.balanceNote = "High stats for early crafting depth";
    } else if (tier.powerScore <= 30 && depth >= 3) {
      tier.balanceFlag = "underpowered";
      tier.balanceNote = "Low stats for deep crafting chain";
    }
  }
  tiers.sort((a, b) => PROGRESSION_STAGES.indexOf(a.stage) - PROGRESSION_STAGES.indexOf(b.stage) ||
    a.craftingDepth - b.craftingDepth || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { stages: PROGRESSION_STAGES, tiers };
}

export function progression(snapshot: Snapshot, milestones: ProgressionMilestone[], query: {
  focus?: string;
  depth: number;
  direction: ProgressionDirection;
}): ProgressionGraph {
  const { items, outputs, depths } = craftingRoutes(snapshot);
  const primary = new Map<string, Route>();
  function dependsOn(from: string, target: string) {
    const pending = [from];
    const seen = new Set<string>();
    for (const id of pending) {
      if (id === target) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      pending.push(...(primary.get(id)?.ingredients ?? []));
    }
    return false;
  }

  function orderedOptions(options: string[]) {
    return options.filter((id) => depths.has(id))
      .sort((a, b) => depths.get(a)! - depths.get(b)!);
  }

  // Select the shortest routes for items that need recipes before expanding loot drops.
  // This keeps the displayed crafting graph acyclic even when loot makes both sides of a conversion reachable.
  const crafted = [...outputs.keys()].filter((id) => depths.has(id)).sort((a, b) =>
    (depths.get(a) || Infinity) - (depths.get(b) || Infinity) || a.localeCompare(b));
  function compareRoutes(a: Route, b: Route) {
    return a.depth! - b.depth! ||
      Number(b.recipe.type === "minecraft:smelting") - Number(a.recipe.type === "minecraft:smelting") ||
      a.recipe.id.localeCompare(b.recipe.id);
  }

  for (const id of crafted) {
    const routes = outputs.get(id)!;
    for (const route of routes) route.slots = route.slots.map(orderedOptions);
    const candidates = routes.filter((route) => route.depth !== null && (!depths.get(id) || route.depth === depths.get(id)));
    candidates.sort(compareRoutes);
    for (const route of candidates) {
      const inputs = route.slots.map((slot) => slot.find((input) => !dependsOn(input, id)));
      if (inputs.some((input) => input === undefined)) continue;
      primary.set(id, { ...route, ingredients: [...new Set(inputs as string[])] });
      break;
    }
  }

  const suggestions = [...starters, ...crafted.filter((id) => !id.startsWith("minecraft:") && !decorative.test(id))
    .sort((a, b) => (primary.get(b)?.depth ?? 0) - (primary.get(a)?.depth ?? 0))];
  const suggested = suggestions.filter((id) => primary.get(id)?.ingredients.length).slice(0, 8).map((id) => items.get(id)!);
  const pinned = milestones.filter(({ itemId }) => items.has(itemId));
  const focus = query.focus ?? (pinned.length ? null : suggested[0]?.id ?? crafted.find((id) => primary.has(id)) ?? null);
  const issues = [...items.values()].filter(({ id }) => !depths.has(id));
  const selected = new Set<string>();
  const edges = new Map<string, ProgressionEdge>();
  const displayedRoutes = new Map<string, Route>();
  function link(from: string, route: Route) {
    const { output: to, recipe } = route;
    selected.add(from);
    selected.add(to);
    displayedRoutes.set(to, route);
    edges.set(JSON.stringify([from, to]), { from, to, recipeId: recipe.id, recipeType: recipe.type, workstation: workstation(recipe) });
  }

  if (focus && items.has(focus)) {
    selected.add(focus);
    if (query.direction !== "unlocks") {
      const pending = [{ id: focus, hops: 0 }];
      const expanded = new Set<string>();
      for (const { id, hops } of pending) {
        if (hops >= query.depth || expanded.has(id)) continue;
        expanded.add(id);
        const route = primary.get(id);
        if (!route) continue;
        for (const input of route.ingredients) {
          link(input, route);
          pending.push({ id: input, hops: hops + 1 });
        }
      }
    }
    if (query.direction !== "requirements") {
      for (const [output, routes] of outputs) {
        if (selected.has(output)) continue;
        const preferred = primary.get(output);
        const route = preferred?.ingredients.includes(focus) ? preferred :
          routes.filter(({ depth, slots }) => depth !== null && slots.some((slot) => slot.includes(focus)))
            .sort(compareRoutes)[0];
        if (route) link(focus, route);
      }
    }
  } else if (!focus) {
    const pins = new Set(pinned.map(({ itemId }) => itemId));
    const spine = new Map<string, string[]>();
    function reaches(from: string, target: string) {
      const pending = [from];
      const seen = new Set<string>();
      for (const id of pending) {
        if (id === target) return true;
        if (seen.has(id)) continue;
        seen.add(id);
        pending.push(...(spine.get(id) ?? []));
      }
      return false;
    }

    for (const target of pins) {
      selected.add(target);
      const pending = [target];
      const next = new Map<string, Route>();
      for (const id of pending) {
        if (id !== target && pins.has(id)) {
          const path: { from: string; route: Route }[] = [];
          for (let from = id; from !== target;) {
            const route = next.get(from)!;
            path.push({ from, route });
            from = route.output;
          }
          if (path.some(({ route }, index) => path.slice(0, index + 1).some(({ from }) => reaches(route.output, from)))) continue;
          for (const { from, route } of path) {
            link(from, route);
            connections(spine, from, route.output);
          }
          continue;
        }
        const preferred = primary.get(id);
        const routes = (outputs.get(id) ?? []).filter(({ depth }) => depth !== null).sort(compareRoutes);
        if (preferred) routes.unshift(preferred);
        for (const route of routes) {
          const inputs = route === preferred ? route.ingredients : route.slots.flat();
          for (const input of inputs) {
            if (input === target || next.has(input) || reaches(id, input)) continue;
            next.set(input, route);
            pending.push(input);
          }
        }
      }
    }
  }

  return { focus, milestones, suggested, issues, edges: [...edges.values()], nodes: [...selected].map((id) => {
    const routes = outputs.get(id) ?? [];
    const route = displayedRoutes.get(id) ?? primary.get(id);
    const depth = depths.get(id) ?? null;
    const bypassRecipes = depth !== null && depth > 0 && routes.some((candidate) =>
      candidate.depth !== null && candidate.depth > depth &&
      candidate.slots.every((slot) => slot.some((input) => !dependsOn(input, id))))
      ? routes.filter((candidate) => candidate.depth === depth).map(({ recipe }) => recipe.id) : [];
    return { item: items.get(id)!, depth, workstation: route ? workstation(route.recipe) : null,
      alternateRecipeCount: Math.max(0, routes.length - 1), bypassRecipes, unobtainable: depth === null };
  }) };
}
