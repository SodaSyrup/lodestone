import { handbookRequirementFields, handbookRequirements, parseHandbookEntry, withHandbookRequirements } from "@lodestone/protocol";
import { existsSync, lstatSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { HandbookConfig, HandbookEntry, HandbookEntryData, HandbookRenameGroupRequest, HandbookRenameGroupResult, HandbookSummary, ModEntry, WorkspaceConfig } from "@lodestone/protocol";
import { filePath, instanceRelativePath, isWorkspaceDirectory, mirrorPackFileToInstance, separatePack, workspaceFiles } from "./files";
import { readJson, writeJson } from "./local-json";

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

export function handbookSummary(workspace: WorkspaceConfig, mods?: ModEntry[]): HandbookSummary {
  const location = configLocation(workspace);
  const config = location?.exists ? checkConfig(readJson(resolveFile(workspace, location)) as HandbookConfig)
    : { loadDefaultEntries: true, hideLockedCategories: false };
  const entries = new Map<string, HandbookEntry>();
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
              advancements.add(id);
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
    advancements: [...advancements].sort(), defaultTarget };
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

function sync(workspace: WorkspaceConfig, location: Location) {
  if (location.rootKind === "pack") mirrorPackFileToInstance(workspace, location.relativePath, instanceRelativePath(location.relativePath));
}

export function renameHandbookGroup(workspace: WorkspaceConfig, mods: ModEntry[] | undefined,
  { category, subcategory, nextName }: HandbookRenameGroupRequest): HandbookRenameGroupResult {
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
    sync(workspace, entry);
  }
  return { updated: changes.length, summary: handbookSummary(workspace, mods) };
}

export function saveHandbookEntry(workspace: WorkspaceConfig, req: Partial<Location> & {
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
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
  } else {
    const old = readJson(file) as Record<string, unknown>;
    if (!old || typeof old !== "object" || Array.isArray(old)) throw new Error("Cannot update the selected entry.");
    for (const key of fields) delete old[key];
    data = { ...old, ...data };
    writeJson(file, data);
  }
  sync(workspace, info);
  return { ...info, data };
}

export function deleteHandbookEntry(workspace: WorkspaceConfig, location: Location) {
  const { file, mirror } = targets(workspace, entryInfo(location));
  unlinkSync(file);
  if (mirror && existsSync(mirror)) unlinkSync(mirror);
}

export function saveHandbookConfig(workspace: WorkspaceConfig, config: HandbookConfig, mods?: ModEntry[]) {
  const location = configLocation(workspace);
  if (!location) throw new Error("Select a workspace first.");
  const { file } = targets(workspace, location);
  const existing = location.exists ? readJson(file) as HandbookConfig : {};
  writeJson(file, { ...existing, ...checkConfig(config) });
  sync(workspace, location);
  return handbookSummary(workspace, mods);
}
