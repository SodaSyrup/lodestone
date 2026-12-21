import JSON5 from "json5";
import { linkSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ModEntry, ObliteratorConfig, ObliteratorListKey, ObliteratorSummary, WorkspaceConfig } from "@lodestone/protocol";
import { isWorkspaceDirectory, readWorkspaceFile, separatePack, writeWorkspaceFile } from "./files";
import { object } from "./local-json";

const configPath = "config/item_obliterator.json5";
const packPaths = [`.pakku/overrides/${configPath}`, `overrides/${configPath}`, configPath];
const listKeys: ObliteratorListKey[] = [
  "blacklisted_items", "blacklisted_nbt", "only_disable_interactions", "only_disable_attacks", "only_disable_recipes",
];

function defaults(): ObliteratorConfig {
  return {
    configVersion: 2,
    blacklisted_items: [],
    blacklisted_nbt: [],
    only_disable_interactions: [],
    only_disable_attacks: [],
    only_disable_recipes: [],
    use_hashmap_optimizations: false,
  };
}

function validateEntry(entry: unknown): entry is string {
  return typeof entry === "string" && entry.trim().length > 0 && !/[\0\r\n\u2028\u2029]/.test(entry);
}

function normalizeConfig(value: unknown): ObliteratorConfig {
  const data = object(value);
  if (data !== value) throw new Error("Expected an Item Obliterator config object.");
  const config = defaults();
  for (const key of listKeys) {
    const list = data[key];
    if (list === undefined) continue;
    if (!Array.isArray(list) || !list.every(validateEntry)) {
      throw new Error(`${key} must contain non-empty strings without NUL characters or line breaks.`);
    }
    config[key] = [...new Set(list)];
  }
  if (data.configVersion !== undefined) {
    if (typeof data.configVersion !== "number" || !Number.isFinite(data.configVersion)) {
      throw new Error("configVersion must be a number.");
    }
    config.configVersion = data.configVersion;
  }
  if (data.use_hashmap_optimizations !== undefined) {
    if (typeof data.use_hashmap_optimizations !== "boolean") {
      throw new Error("use_hashmap_optimizations must be true or false.");
    }
    config.use_hashmap_optimizations = data.use_hashmap_optimizations;
  }
  return { ...data, ...config };
}

function parseConfig(source: string) {
  return normalizeConfig(JSON5.parse(source));
}

// JSON5 validates the document first. Skip strings and comments when locating top-level values.
function valueRanges(source: string) {
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/|[{}[\],:]|[^\s{}[\],:\/]+/g;
  const ranges = new Map<string, { start: number; end: number }>();
  let depth = 0;
  let key: string | undefined;
  let start = -1;
  let end = 0;
  for (const match of source.matchAll(tokens)) {
    const token = match[0];
    if (token.startsWith("/")) continue;
    if (depth === 1 && (token === "," || token === "}")) {
      if (key !== undefined && start >= 0) ranges.set(key, { start, end });
      key = undefined;
      start = -1;
    } else if (depth === 1 && key === undefined) {
      key = Object.keys(JSON5.parse("{" + token + ":0}"))[0];
    } else if (depth === 1 && token !== ":" && start < 0) {
      start = match.index;
    }
    if (token === "{" || token === "[") depth++;
    if (token === "}" || token === "]") depth--;
    end = match.index + token.length;
  }
  return ranges;
}

function updateConfig(source: string, value: unknown) {
  const previous = parseConfig(source);
  const config = normalizeConfig({ ...previous, ...object(value) });
  const ranges = valueRanges(source);
  const edits = [];
  for (const key of Object.keys(defaults()) as (keyof ObliteratorConfig)[]) {
    const text = JSON.stringify(config[key]);
    if (JSON.stringify(previous[key]) === text) continue;
    const range = ranges.get(key);
    if (!range) return formatObliteratorJson5(config);
    edits.push({ ...range, text });
  }
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    source = source.slice(0, start) + text + source.slice(end);
  }
  return source;
}

export function formatObliteratorJson5(config: ObliteratorConfig): string {
  const known = defaults();
  const extra = Object.entries(config).filter(([key]) => !Object.hasOwn(known, key))
    .map(([key, value]) => ",\n  " + JSON.stringify(key) + ": " + JSON5.stringify(value)).join("");
  const list = (key: ObliteratorListKey) => {
    const entries = config[key];
    const value = entries.length ? `[\n${entries.map((entry) => `    ${JSON.stringify(entry)}`).join(",\n")}\n  ]` : "[]";
    return `  "${key}": ${value},`;
  };
  return `{
  // -----------------------------------------------------------
  //              Item Obliterator by ElocinDev
  // -----------------------------------------------------------
  // How to add items?
  // Separate entries with a comma. Omit the comma after the last entry.
  // Start an entry with ! to use a regular expression.
  // Example: "!minecraft:.*_sword" disables all swords.
  // -----------------------------------------------------------
  // Do not touch this
  "configVersion": ${config.configVersion},
  // -----------------------------------------------------------
  // Items here will be unusable completely
  // Example: minecraft:diamond
${list("blacklisted_items")}
  // -----------------------------------------------------------
  // Removes items that contain a matching NBT tag or component.
  // Use with caution. A large list can cause lag.
  // Example: Potion:"minecraft:regeneration"
  // Start an entry with ! to use a regular expression.
${list("blacklisted_nbt")}
  // -----------------------------------------------------------
  // Items here will not be able to be right-clicked (Interact)
  // Example: minecraft:apple
${list("only_disable_interactions")}
  // -----------------------------------------------------------
  // Items here will not be able to be used to attack
  // Example: minecraft:diamond_sword
${list("only_disable_attacks")}
  // -----------------------------------------------------------
  // Items here will get their recipes disabled
  // This also applies to blacklisted items.
${list("only_disable_recipes")}
  // -----------------------------------------------------------
  // Recommended for 20 or more blacklisted items.
  // Enabling this disables regular expressions in the item lists.
  // NBT regular expressions still apply.
  "use_hashmap_optimizations": ${config.use_hashmap_optimizations}${extra}
}
`;
}

type RootKind = ObliteratorSummary["rootKind"];
type Location = { root: string; rootKind: RootKind; relativePath: string };

export function obliteratorFileWorkspace(workspace: WorkspaceConfig, path: unknown, rootKind: unknown) {
  if (rootKind === "pack" && workspace.packPath && packPaths.some((candidate) => candidate === path)) return workspace;
  if (rootKind === "instance" && workspace.instancePath && path === configPath) return { ...workspace, packPath: null };
}

function locate(root: string | null, rootKind: RootKind, paths: string[]): Location | undefined {
  if (!root) return;
  for (const relativePath of paths) {
    if (isWorkspaceDirectory(root, dirname(relativePath)) &&
        lstatSync(join(root, relativePath), { throwIfNoEntry: false })?.isFile()) {
      return { root, rootKind, relativePath };
    }
  }
}

function detect(workspace: WorkspaceConfig) {
  return locate(workspace.packPath, "pack", packPaths) ?? locate(workspace.instancePath, "instance", [configPath]);
}

function readConfig(workspace: WorkspaceConfig, location: Location) {
  const fileWorkspace = obliteratorFileWorkspace(workspace, location.relativePath, location.rootKind)!;
  return readWorkspaceFile(fileWorkspace, location.relativePath).content;
}

export function obliteratorSummary(workspace: WorkspaceConfig, mods: ModEntry[] = []): ObliteratorSummary {
  const location = detect(workspace);
  const detected = !!location;
  const summary: ObliteratorSummary = {
    detected,
    modInstalled: detected || mods.some(({ id, name }) => /^item[_-]obliterator$/i.test(id) || /^item obliterator$/i.test(name)),
    configPath: location ? join(location.root, location.relativePath) : null,
    relativePath: location?.relativePath ?? null,
    rootKind: location?.rootKind ?? (workspace.packPath ? "pack" : "instance"),
    config: defaults(),
  };
  if (location) {
    try {
      summary.config = parseConfig(readConfig(workspace, location));
    } catch (error) {
      summary.parseError = (error as Error).message;
    }
  }
  return summary;
}

function writeConfig(workspace: WorkspaceConfig, location: Location, content: string) {
  const { root, rootKind, relativePath } = location;
  let target = realpathSync(root);
  for (const directory of dirname(relativePath).split("/")) {
    target = join(target, directory);
    const stats = lstatSync(target, { throwIfNoEntry: false });
    if (!stats) mkdirSync(target);
    else if (!stats.isDirectory()) throw new Error(`Expected a workspace directory at ${target}.`);
  }
  target = join(target, "item_obliterator.json5");
  if (lstatSync(target, { throwIfNoEntry: false })) {
    writeWorkspaceFile(obliteratorFileWorkspace(workspace, relativePath, rootKind)!, relativePath, content, undefined, undefined);
  } else {
    const temp = `${target}.${crypto.randomUUID()}.tmp`;
    try {
      writeFileSync(temp, content, { flag: "wx" });
      // A file created concurrently must not be overwritten.
      linkSync(temp, target);
    } finally {
      rmSync(temp, { force: true });
    }
  }
}

export function saveObliteratorConfig(workspace: WorkspaceConfig, value: unknown, mods?: ModEntry[]) {
  const existing = detect(workspace);
  const { packPath, instancePath } = workspace;
  const root = packPath ?? instancePath;
  if (!root) throw new Error("Set a pack or instance folder first.");
  const location = existing ?? {
    root,
    rootKind: packPath ? "pack" : "instance",
    relativePath: packPath && isWorkspaceDirectory(packPath, ".pakku") ? packPaths[0]! : configPath,
  };
  const content = existing ? updateConfig(readConfig(workspace, existing), value)
    : formatObliteratorJson5(normalizeConfig(value));
  writeConfig(workspace, location, content);
  return obliteratorSummary(workspace, mods);
}

export function toggleObliteratorEntry(workspace: WorkspaceConfig, value: unknown, mods?: ModEntry[]) {
  const { list, entry, enabled } = object(value);
  const key = listKeys.find((key) => key === list);
  if (!key || !validateEntry(entry) || typeof enabled !== "boolean") throw new Error("Invalid Item Obliterator rule.");
  const { config, parseError } = obliteratorSummary(workspace);
  if (parseError) throw new Error(`Fix the Item Obliterator config before editing rules. ${parseError}`);
  config[key] = enabled ? [...new Set([...config[key], entry])] : config[key].filter((rule) => rule !== entry);
  return saveObliteratorConfig(workspace, config, mods);
}

export function syncObliteratorToInstance(workspace: WorkspaceConfig) {
  const location = locate(workspace.packPath, "pack", packPaths);
  if (!separatePack(workspace) || !location || !workspace.instancePath ||
      realpathSync(location.root) === realpathSync(workspace.instancePath)) {
    throw new Error("Set separate pack and instance folders and add an Item Obliterator pack config first.");
  }
  const content = readConfig(workspace, location);
  parseConfig(content);
  writeConfig(workspace, { root: workspace.instancePath, rootKind: "instance", relativePath: configPath }, content);
  return { ok: true, targetPath: join(workspace.instancePath, configPath) };
}
