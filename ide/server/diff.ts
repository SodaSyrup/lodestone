import type { EntryDiff, RecipeEntry, RegistryEntry, Snapshot, VersionDiff } from "@lodestone/protocol";

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function comparable(entry: RegistryEntry) {
  if ("entries" in entry) return { ...entry, entries: [...new Set(entry.entries)].sort() };
  if ("ingredients" in entry) {
    const { grid, width, height, ingredients, ...rest } = entry;
    if (entry.type.endsWith(":crafting_shapeless")) {
      return { ...rest, ingredients: ingredients.map(canonical).sort() };
    }
    if (grid) return { ...rest, grid, width, height };
  }
  if ("name" in entry) {
    const { iconUrl, ...item } = entry;
    return { ...item, modId: item.modId ?? item.id.split(":")[0], tooltip: item.tooltip ?? [] };
  }
  return entry;
}

function compare<T extends RegistryEntry>(before: T[], after: T[]): EntryDiff<T> {
  const key = (entry: T) => "registry" in entry ? `${entry.id}|${entry.registry}` : entry.id;
  const oldEntries = new Map(before.map((entry) => [key(entry), entry]));
  const newEntries = new Map(after.map((entry) => [key(entry), entry]));
  return {
    added: after.filter((entry) => !oldEntries.has(key(entry))),
    removed: before.filter((entry) => !newEntries.has(key(entry))),
    changed: before.flatMap((entry) => {
      const current = newEntries.get(key(entry));
      return current && canonical(comparable(entry)) !== canonical(comparable(current))
        ? [{ before: entry, after: current }] : [];
    }),
  };
}

function entryName(entry: RegistryEntry) {
  return "registry" in entry ? `\`#${entry.id}\` (${entry.registry})` : `\`${entry.id}\``;
}

function output(recipe: RecipeEntry) {
  return recipe.result ? `${recipe.result.count} × \`${recipe.result.item}\`` : "variable result";
}

export function versionDiff(base: Snapshot, target: Snapshot): VersionDiff {
  const items = compare(base.items, target.items);
  const tags = compare(base.tags, target.tags);
  const recipes = compare(base.recipes, target.recipes);
  const label = (snapshot: Snapshot) => (snapshot.metadata.versionLabel ?? snapshot.metadata.id).replace(/[\r\n]/g, " ");
  const lines = [`# ${label(base)} to ${label(target)}`];
  for (const [heading, diff] of [["Items", items], ["Tags", tags], ["Recipes", recipes]] as const) {
    const changes = [
      ...diff.added.map((entry) => `- Added ${entryName(entry)}`),
      ...diff.removed.map((entry) => `- Removed ${entryName(entry)}`),
      ...diff.changed.map(({ before, after }) => {
        const prefix = `- Changed ${entryName(after)}`;
        if ("result" in before && "result" in after) {
          return output(before) === output(after)
            ? `${prefix} (recipe definition)`
            : `${prefix} (output from ${output(before)} to ${output(after)})`;
        }
        if ("entries" in before && "entries" in after) {
          const added = after.entries.filter((id) => !before.entries.includes(id));
          const removed = before.entries.filter((id) => !after.entries.includes(id));
          return [prefix, added.length && `  - Added members ${added.join(", ")}`,
            removed.length && `  - Removed members ${removed.join(", ")}`].filter(Boolean).join("\n");
        }
        if ("name" in before && "name" in after && before.maxStackSize !== after.maxStackSize) {
          return `${prefix} (stack size from ${before.maxStackSize} to ${after.maxStackSize})`;
        }
        return prefix;
      }),
    ];
    if (changes.length) lines.push("", `## ${heading}`, "", ...changes);
  }
  const oldMods = new Map((base.mods ?? []).map((mod) => [mod.id, mod]));
  const newMods = new Map((target.mods ?? []).map((mod) => [mod.id, mod]));
  const mods: VersionDiff["mods"] = {
    added: [...newMods.values()].filter(({ id }) => !oldMods.has(id)),
    removed: [...oldMods.values()].filter(({ id }) => !newMods.has(id)),
    changed: [...oldMods.values()].flatMap((before) => {
      const after = newMods.get(before.id);
      return after && before.version !== after.version ? [{ id: before.id, before, after }] : [];
    }),
  };
  if (mods.added.length || mods.removed.length || mods.changed.length) {
    lines.push("", "## Mods", "",
      ...mods.added.map(({ id, version }) => `- Added \`${id}\` (${version ?? "unknown version"})`),
      ...mods.removed.map(({ id, version }) => `- Removed \`${id}\` (${version ?? "unknown version"})`),
      ...mods.changed.map(({ id, before, after }) => `- Updated \`${id}\` from ${before.version ?? "unknown"} to ${after.version ?? "unknown"}`));
  }
  const configId = ({ file, key, modId }: Snapshot["configSpecs"][number]) => JSON.stringify([file, key, modId]);
  const oldConfigs = new Map(base.configSpecs.map((entry) => [configId(entry), entry]));
  const configs: VersionDiff["configs"] = { changed: target.configSpecs.flatMap((entry) => {
    const old = oldConfigs.get(configId(entry));
    if (!old) return [];
    const before = old.liveValue ?? old.defaultValue;
    const after = entry.liveValue ?? entry.defaultValue;
    const { file, key, modId } = entry;
    return canonical(before) === canonical(after) ? [] : [{ file, key, modId, before, after }];
  }) };
  if (configs.changed.length) lines.push("", "## Configs", "", ...configs.changed.map(
    ({ file, key, modId, before, after }) => `- Changed \`${file}\` / \`${key}\` (${modId}) from \`${JSON.stringify(before)}\` to \`${JSON.stringify(after)}\``,
  ));
  if (lines.length === 1) lines.push("", "No changes.");
  return { base: base.metadata, target: target.metadata, items, tags, recipes, mods, configs, changelog: lines.join("\n") + "\n" };
}
