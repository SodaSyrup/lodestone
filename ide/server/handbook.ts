import { handbookRequirementFields, handbookRequirements, parseHandbookEntry, withHandbookRequirements } from "@lodestone/protocol";
import { isDeepStrictEqual } from "node:util";
import { constants, copyFileSync, renameSync, rmSync, existsSync, lstatSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { HandbookTriggerKind, HandbookTriggerSpec, HandbookSaveTriggerRequest, HandbookConfig, HandbookEntry, HandbookEntryData, HandbookRenameGroupRequest, HandbookRenameGroupResult, HandbookSummary, ModEntry, WorkspaceConfig } from "@lodestone/protocol";
import { filePath, instanceRelativePath, isWorkspaceDirectory, mirrorPackFileToInstance, separatePack, workspaceFiles } from "./files";
import { object, readJson, writeJson } from "./local-json";

type Kind = HandbookEntry["rootKind"];
type Location = Pick<HandbookEntry, "relativePath" | "rootKind">;
const configFile = "config/travellers_handbook.json";
const namePattern = /^[a-z0-9_.-]+$/;
const fields = ["category", "subcategory", "title", "description", "incompleteDescription", ...handbookRequirementFields];

function roots(workspace: WorkspaceConfig) {
  const result: { root: string; rootKind: Kind; prefix: string }[] = [];
  if (workspace.packPath) {
    for (const prefix of [".pakku/overrides/", "overrides/", ""]) {
      result.push({ root: workspace.packPath, rootKind: "pack", prefix });
    }
  }
  if (workspace.instancePath && workspace.instancePath !== workspace.packPath) {
    result.push({ root: workspace.instancePath, rootKind: "instance", prefix: "" });
  }
  return result;
}

function resolveFile(workspace: WorkspaceConfig, { rootKind, relativePath }: Location) {
  const root = rootKind === "pack" ? workspace.packPath : rootKind === "instance" ? workspace.instancePath : null;
  if (!root || !lstatSync(root).isDirectory()) throw new Error("Select a valid workspace folder.");
  const { target } = filePath({ ...workspace, packPath: root }, relativePath);
  const stats = lstatSync(target, { throwIfNoEntry: false });
  if (stats && (!stats.isFile() || stats.nlink !== 1)) throw new Error("Expected a regular file without links.");
  return target;
}

function configLocation(workspace: WorkspaceConfig) {
  const locations = roots(workspace);
  const existing = locations.find(({ root, prefix }) =>
    isWorkspaceDirectory(root, prefix + "config") && existsSync(join(root, prefix + configFile)));
  const base = existing ?? locations.find(({ root, prefix }) => !prefix ||
    isWorkspaceDirectory(root, prefix) || (prefix.startsWith(".pakku") && isWorkspaceDirectory(root, ".pakku")));
  if (base) return { rootKind: base.rootKind, relativePath: base.prefix + configFile, exists: !!existing };
}

function checkConfig(config: HandbookConfig) {
  if (typeof config?.loadDefaultEntries !== "boolean" || typeof config.hideLockedCategories !== "boolean" ||
      (config.reduceRuneMotion !== undefined && typeof config.reduceRuneMotion !== "boolean")) {
    throw new Error("Handbook switches must be true or false.");
  }
  const { loadDefaultEntries, hideLockedCategories, reduceRuneMotion, entryToastDelayTicks } = config;
  if (entryToastDelayTicks !== undefined && (!Number.isSafeInteger(entryToastDelayTicks) || entryToastDelayTicks < 0)) {
    throw new Error("Entry toast delay must be a nonnegative integer.");
  }
  return { loadDefaultEntries, hideLockedCategories,
    ...(reduceRuneMotion !== undefined && { reduceRuneMotion }),
    ...(entryToastDelayTicks !== undefined && { entryToastDelayTicks }) };
}

function folders(root: string, dir: string) {
  if (!isWorkspaceDirectory(root, dir)) return [];
  return readdirSync(join(root, dir), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
}

function criterion(kind: HandbookTriggerKind, target: string) {
  const item = { items: target.startsWith("#") ? target : [target] };
  const entity = (predicate: object) => [{ condition: "minecraft:entity_properties", entity: "this", predicate }];
  switch (kind) {
    case "has_items": return { trigger: "minecraft:inventory_changed", conditions: { items: [item] } };
    case "consume_item": return { trigger: "minecraft:consume_item", conditions: { item } };
    case "enter_dimension": return { trigger: "minecraft:changed_dimension", conditions: { to: target } };
    case "kill_entity": return { trigger: "minecraft:player_killed_entity", conditions: { entity: entity({ type: target }) } };
    case "visit_biome":
    case "visit_structure": {
      const location = kind === "visit_biome" ? { biomes: target } : { structures: target };
      return { trigger: "minecraft:location", conditions: { player: entity({ location }) } };
    }
    default: throw new Error("Unknown unlock condition.");
  }
}

function validTarget(kind: HandbookTriggerKind, value: unknown): value is string {
  return typeof value === "string" && /^#?[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(value) &&
    (!value.startsWith("#") || kind === "has_items" || kind === "consume_item");
}

export function buildTriggerAdvancement(spec: HandbookTriggerSpec): Record<string, unknown> {
  if (!Array.isArray(spec?.targets) || !spec.targets.length || (spec.kind !== "has_items" && spec.targets.length !== 1) ||
      (spec.match !== undefined && spec.match !== "all" && spec.match !== "any")) throw new Error("Check the unlock condition.");
  const criteria = Object.fromEntries(spec.targets.map((target, i) => {
    if (!validTarget(spec.kind, target)) throw new Error("Enter a valid target ID, such as minecraft:apple.");
    return ["target_" + (i + 1), criterion(spec.kind, target)];
  }));
  return spec.targets.length > 1 && spec.match !== "all" ? { criteria, requirements: [Object.keys(criteria)] } : { criteria };
}

export function parseTriggerAdvancement(json: unknown): HandbookTriggerSpec | undefined {
  const data = object(json);
  if (Object.keys(data).some(key => key !== "criteria" && key !== "requirements")) return;
  const criteria = object(data.criteria);
  const keys = Object.keys(criteria);
  if (!keys.length) return;
  const spec: HandbookTriggerSpec = { kind: "has_items", targets: [] };
  for (const key of keys) {
    const row = object(criteria[key]);
    const conditions = object(row.conditions);
    const first = (value: unknown) => Array.isArray(value) ? value[0] : value;
    let target: unknown;
    switch (row.trigger) {
      case "minecraft:inventory_changed": target = first(object(first(conditions.items)).items); break;
      case "minecraft:consume_item": spec.kind = "consume_item"; target = first(object(conditions.item).items); break;
      case "minecraft:changed_dimension": spec.kind = "enter_dimension"; target = conditions.to; break;
      case "minecraft:player_killed_entity":
        spec.kind = "kill_entity";
        target = object(object(first(conditions.entity)).predicate).type;
        break;
      case "minecraft:location": {
        const location = object(object(object(first(conditions.player)).predicate).location);
        spec.kind = location.biomes ? "visit_biome" : "visit_structure";
        target = location.biomes ?? location.structures;
        break;
      }
      default: return;
    }
    // Leave custom predicates and extra restrictions in the raw picker.
    if (keys.length > 1 && spec.kind !== "has_items") return;
    if (!validTarget(spec.kind, target) || !isDeepStrictEqual(row, criterion(spec.kind, target))) return;
    spec.targets.push(target);
  }
  const groups = data.requirements;
  if (groups !== undefined) {
    if (!Array.isArray(groups) || !groups.every(Array.isArray) ||
        !isDeepStrictEqual(groups.flat().sort(), keys.sort())) return;
    if (groups.length !== 1 && !groups.every(group => group.length === 1)) return;
  }
  if (keys.length > 1) spec.match = groups?.length === 1 ? "any" : "all";
  return spec;
}

interface HandbookWrite {
  file: string;
  mirror?: string;
  data: unknown;
}

function writeBatch(writes: HandbookWrite[]) {
  const files = writes.flatMap(({ file, mirror, data }) => (mirror ? [file, mirror] : [file]).map(path => ({ path, data })));
  if (new Set(files.map(f => f.path)).size !== files.length) throw new Error("Duplicate handbook file.");
  const staged: { path: string; temp: string; backup?: string }[] = [];
  let committed = 0;
  try {
    for (const { path, data } of files) {
      mkdirSync(dirname(path), { recursive: true });
      const temp = path + "." + crypto.randomUUID() + ".tmp";
      const stage = { path, temp, backup: existsSync(path) ? temp + ".bak" : undefined };
      staged.push(stage);
      writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
      if (stage.backup) copyFileSync(path, stage.backup, constants.COPYFILE_EXCL);
    }
    for (const { path, temp } of staged) {
      renameSync(temp, path);
      committed++;
    }
  } catch (error) {
    for (const { path, backup } of staged.slice(0, committed).reverse()) {
      if (backup) renameSync(backup, path);
      else unlinkSync(path);
    }
    throw error;
  } finally {
    for (const { temp, backup } of staged) {
      rmSync(temp, { force: true });
      if (backup) rmSync(backup, { force: true });
    }
  }
}

function prepareTrigger(workspace: WorkspaceConfig, req: HandbookSaveTriggerRequest) {
  const fallback = req.packBaseDir === undefined ? handbookSummary(workspace).defaultTarget : undefined;
  const base = req.packBaseDir ?? fallback?.baseRelativeDir;
  const rootKind = req.rootKind ?? fallback?.rootKind ?? (workspace.packPath ? "pack" : "instance");
  const { advancementId, trigger } = req;
  if (typeof base !== "string" || !base.endsWith("/traveller_entries") || typeof advancementId !== "string" ||
      !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(advancementId)) throw new Error("Invalid trigger path.");
  const check = entryInfo({ rootKind, relativePath: base + "/check.json" });
  if (check.namespace === "." || check.namespace === "..") throw new Error("Invalid trigger namespace.");
  const [namespace, path] = advancementId.split(":");
  const relativePath = dirname(dirname(base)) + "/" + namespace + "/advancement/" + path + ".json";
  const files = targets(workspace, { rootKind, relativePath });
  for (const file of [files.file, files.mirror]) {
    if (file && existsSync(file) && !parseTriggerAdvancement(readJson(file))) {
      throw new Error("Cannot replace a custom advancement: " + advancementId);
    }
  }
  return { write: { ...files, data: buildTriggerAdvancement(trigger) }, result: { advancementId, relativePath, trigger } };
}

export function saveHandbookTrigger(workspace: WorkspaceConfig, req: HandbookSaveTriggerRequest) {
  const { write, result } = prepareTrigger(workspace, req);
  writeBatch([write]);
  return result;
}

export function handbookSummary(workspace: WorkspaceConfig, mods?: ModEntry[]): HandbookSummary {
  const location = configLocation(workspace);
  const config = location?.exists ? checkConfig(readJson(resolveFile(workspace, location)) as HandbookConfig)
    : { loadDefaultEntries: true, hideLockedCategories: false };
  const entries = new Map<string, HandbookEntry>();
  const advancementTriggers: Record<string, HandbookTriggerSpec> = {};
  const advancements = new Set<string>();
  let defaultTarget: HandbookSummary["defaultTarget"];
  for (const { root, rootKind, prefix } of roots(workspace)) {
    const packs = prefix + "config/openloader/packs";
    const sources = folders(root, packs).map(packName => ({ packName, dir: packs + "/" + packName }));
    sources.push({ packName: "KubeJS", dir: prefix + "kubejs" });
    for (const { packName, dir } of sources) {
      for (const namespace of folders(root, dir + "/data").filter(n => namePattern.test(n))) {
        for (const kind of ["traveller_entries", "advancement", "advancements"]) {
          const baseRelativeDir = [dir, "data", namespace, kind].join("/");
          if (!isWorkspaceDirectory(root, baseRelativeDir)) continue;
          if (kind === "traveller_entries") defaultTarget ??= { rootKind, packName, namespace, baseRelativeDir };
          for (const relativePath of workspaceFiles(root, baseRelativeDir)) {
            if (!relativePath.endsWith(".json")) continue;
            const entryPath = relativePath.slice(baseRelativeDir.length + 1, -5);
            const id = namespace + ":" + entryPath;
            if (kind !== "traveller_entries") {
              if (advancements.has(id)) continue;
              advancements.add(id);
              try {
                const spec = parseTriggerAdvancement(readJson(resolveFile(workspace, { rootKind, relativePath })));
                if (spec) advancementTriggers[id] = spec;
              } catch {
                // Keep unreadable advancements available by ID.
              }
              continue;
            }
            if (entries.has(id)) continue;
            try {
              const data = parseHandbookEntry(readJson(resolveFile(workspace, { rootKind, relativePath })) as HandbookEntryData);
              entries.set(id, { id, namespace, entryPath, relativePath, rootKind, packName, data });
            } catch {
              // One invalid file must not hide the rest of the book.
            }
          }
        }
      }
    }
  }
  const modInstalled = !!mods?.some(mod => mod.id === "travellers_handbook");
  if (!defaultTarget && location) {
    const prefix = location.relativePath.slice(0, -configFile.length);
    defaultTarget = { rootKind: location.rootKind, packName: "KubeJS", namespace: "kubejs",
      baseRelativeDir: prefix + "kubejs/data/kubejs/traveller_entries" };
  }
  return { detected: modInstalled || !!location?.exists || !!entries.size, modInstalled, config,
    configTarget: location && { relativePath: location.relativePath, rootKind: location.rootKind },
    configPath: location?.exists ? location.relativePath : null, entries: [...entries.values()],
    advancementTriggers, advancements: [...advancements].sort(), defaultTarget };
}

function targets(workspace: WorkspaceConfig, location: Location) {
  const file = resolveFile(workspace, location);
  const mirror = location.rootKind === "pack" && separatePack(workspace)
    ? resolveFile(workspace, { rootKind: "instance", relativePath: instanceRelativePath(location.relativePath) }) : undefined;
  return { file, mirror };
}

function entryInfo({ rootKind, relativePath }: Location) {
  const path = rootKind === "pack" ? relativePath.replace(/^(?:\.pakku\/)?overrides\//, "") : relativePath;
  const match = /^(?:kubejs|config\/openloader\/packs\/([^/]+))\/data\/([a-z0-9_.-]+)\/traveller_entries\/([a-z0-9_./-]+)\.json$/.exec(path);
  if (!match || match[3].split("/").some(part => !part || part === "." || part === "..")) throw new Error("Invalid handbook entry path.");
  const [, packName = "KubeJS", namespace, entryPath] = match;
  return { rootKind, relativePath, namespace, entryPath, packName, id: namespace + ":" + entryPath };
}

async function sync(workspace: WorkspaceConfig, location: Location) {
  if (location.rootKind === "pack") await mirrorPackFileToInstance(workspace, location.relativePath, instanceRelativePath(location.relativePath));
}

export async function renameHandbookGroup(workspace: WorkspaceConfig, mods: ModEntry[] | undefined,
  { category, subcategory, nextName }: HandbookRenameGroupRequest): Promise<HandbookRenameGroupResult> {
  if (typeof category !== "string" || !category.trim() ||
      (subcategory !== undefined && typeof subcategory !== "string")) throw new Error("Invalid handbook group.");
  if (typeof nextName !== "string" || !nextName.trim() || nextName.includes("\0")) throw new Error("Enter a valid group name.");
  nextName = nextName.trim();
  const summary = handbookSummary(workspace, mods);
  const matches = summary.entries.filter(({ data }) => data.category === category &&
    (subcategory === undefined || data.subcategory === subcategory));
  if (!matches.length || nextName === (subcategory ?? category)) return { updated: 0, summary };

  const field = subcategory === undefined ? "category" : "subcategory";
  const changes = matches.map(entry => {
    const { file } = targets(workspace, entry);
    const raw = readJson(file);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Expected a handbook entry.");
    return { entry, file, data: { ...raw, [field]: nextName } };
  });
  for (const { entry, file, data } of changes) {
    writeJson(file, data);
    await sync(workspace, entry);
  }
  return { updated: changes.length, summary: handbookSummary(workspace, mods) };
}

export function saveHandbookEntry(workspace: WorkspaceConfig, req: Partial<Location> & {
  triggers?: Pick<HandbookSaveTriggerRequest, "advancementId" | "trigger">[];
  entryPath?: string; namespace?: string; data: HandbookEntryData;
}): HandbookEntry {
  const parsed = parseHandbookEntry(req.data);
  let data = withHandbookRequirements(parsed, handbookRequirements(parsed));
  let { relativePath, rootKind } = req;
  const create = relativePath === undefined;
  if (create) {
    const { defaultTarget, entries } = handbookSummary(workspace);
    const namespace = req.namespace ?? defaultTarget?.namespace;
    if (!defaultTarget || typeof namespace !== "string" || !namePattern.test(namespace) || typeof req.entryPath !== "string" ||
        (rootKind !== undefined && rootKind !== defaultTarget.rootKind)) throw new Error("Check the namespace and target folder.");
    if (entries.some(e => e.id === namespace + ":" + req.entryPath)) throw new Error("This entry ID already exists.");
    rootKind = defaultTarget.rootKind;
    relativePath = dirname(dirname(defaultTarget.baseRelativeDir)) + "/" + namespace + "/traveller_entries/" + req.entryPath + ".json";
  }
  if (rootKind === undefined) rootKind = workspace.packPath ? "pack" : "instance";
  if (!relativePath || typeof relativePath !== "string" || !rootKind) throw new Error("Select an entry.");
  const info = entryInfo({ relativePath, rootKind });
  const { file, mirror } = targets(workspace, info);
  if (create) {
    if (mirror && existsSync(mirror)) throw new Error("The instance already has this entry.");
    if (existsSync(file)) throw new Error("This entry file already exists.");
  } else {
    const old = readJson(file) as Record<string, unknown>;
    if (!old || typeof old !== "object" || Array.isArray(old)) throw new Error("Cannot update the selected entry.");
    for (const key of fields) delete old[key];
    data = { ...old, ...data };
  }
  const referenced = new Set(handbookRequirements(data).filter(row => row.class === "advancement").map(row => row.id));
  const packBaseDir = relativePath.slice(0, -info.entryPath.length - 6);
  const writes = (req.triggers ?? []).map(({ advancementId, trigger }) => {
    if (!referenced.has(advancementId)) throw new Error("The entry does not use this trigger.");
    return prepareTrigger(workspace, { advancementId, trigger, packBaseDir, rootKind }).write;
  });
  writeBatch([...writes, { file, mirror, data }]);
  return { ...info, data };
}

export function deleteHandbookEntry(workspace: WorkspaceConfig, location: Location) {
  const { file, mirror } = targets(workspace, entryInfo(location));
  unlinkSync(file);
  if (mirror && existsSync(mirror)) unlinkSync(mirror);
}

export async function saveHandbookConfig(workspace: WorkspaceConfig, config: HandbookConfig, mods?: ModEntry[]) {
  const location = configLocation(workspace);
  if (!location) throw new Error("Select a workspace first.");
  const { file } = targets(workspace, location);
  const existing = location.exists ? readJson(file) as HandbookConfig : {};
  writeJson(file, { ...existing, ...checkConfig(config) });
  await sync(workspace, location);
  return handbookSummary(workspace, mods);
}
