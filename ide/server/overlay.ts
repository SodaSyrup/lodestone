import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { parse, type CallExpression, type Expression } from "acorn";
import { simple } from "acorn-walk";
import { openPromise } from "yauzl";
import type { Snapshot, VirtualOverlaySummary, WorkspaceConfig } from "@lodestone/protocol";
import { isWorkspaceDirectory, workspaceFiles } from "./files";
import { object, string } from "./local-json";

const empty = (): VirtualOverlaySummary => ({ virtualItems: [], configDiffs: [], modJarChanges: [], reconciliationIssues: [] });
type VirtualItem = VirtualOverlaySummary["virtualItems"][number];
type DiskMod = Omit<VirtualOverlaySummary["modJarChanges"][number], "status">;

function value(node: Expression | undefined) {
  return node?.type === "Literal" && typeof node.value === "string" ? node.value : undefined;
}

function method(call: CallExpression, receiver: string, name: string) {
  const { callee } = call;
  return callee.type === "MemberExpression" && !callee.computed &&
    callee.object.type === "Identifier" && callee.object.name === receiver &&
    callee.property.type === "Identifier" && callee.property.name === name;
}

function registrations(text: string, sourcePath: string): VirtualItem[] {
  const items: VirtualItem[] = [];
  simple(parse(text, { ecmaVersion: "latest" }), {
    CallExpression(call) {
      if (!method(call, "StartupEvents", "registry")) return;
      const [registry, callback] = call.arguments;
      if (registry?.type !== "Literal" || !callback ||
          (callback.type !== "ArrowFunctionExpression" && callback.type !== "FunctionExpression")) return;
      const kind = value(registry);
      if (kind !== "item" && kind !== "block" && kind !== "fluid") return;
      const event = callback.params[0];
      if (event?.type !== "Identifier") return;
      simple(callback.body, {
        CallExpression(create) {
          if (!method(create, event.name, "create")) return;
          const argument = create.arguments[0];
          const raw = argument?.type === "Literal" ? value(argument) : undefined;
          if (!raw || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(raw)) return;
          const id = raw.includes(":") ? raw : `kubejs:${raw}`;
          const name = id.split(":")[1].replace(/[_/]+/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
          items.push({ id, name, kind, sourcePath });
        },
      });
    },
  });
  return items;
}

function readBounded(path: string, maxSize: number) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > maxSize) throw new Error("Unsupported file.");
  return readFileSync(path);
}

const metadataFiles = new Set(["fabric.mod.json", "META-INF/neoforge.mods.toml", "META-INF/mods.toml", "META-INF/MANIFEST.MF"]);

const jarCache = new Map<string, { key: string; mods: Promise<DiskMod[]> }>();

function jarMods(path: string, file: string) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile()) throw new Error("Unsupported archive.");
  const key = `${file}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  const cached = jarCache.get(path);
  if (cached?.key === key) return cached.mods;
  if (jarCache.size >= 1024) jarCache.delete(jarCache.keys().next().value!);
  const mods = scanJar(path, file);
  jarCache.set(path, { key, mods });
  return mods;
}

export async function scanJar(path: string, file: string): Promise<DiskMod[]> {
  const zip = await openPromise(path, { lazyEntries: true, autoClose: false });
  const entries = new Map<string, string>();
  try {
    for await (const entry of zip.eachEntry()) {
      if (!metadataFiles.has(entry.fileName) || entry.uncompressedSize > 256 * 1024) continue;
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk);
      entries.set(entry.fileName, Buffer.concat(chunks).toString("utf8"));
      if (entries.has("fabric.mod.json")) break;
    }
  } finally {
    zip.close();
  }
  const read = (name: string) => entries.get(name);
  const fabric = read("fabric.mod.json");
  if (fabric) {
    const { id, name, version } = object(JSON.parse(fabric));
    return string(id) ? [{ file, modId: string(id), name: string(name), version: string(version) }] : [];
  }
  const forge = read("META-INF/neoforge.mods.toml") ?? read("META-INF/mods.toml");
  if (!forge) return [];
  const { mods } = object(Bun.TOML.parse(forge));
  if (!Array.isArray(mods)) return [];
  const manifestVersion = read("META-INF/MANIFEST.MF")?.match(/^Implementation-Version:\s*(.+)$/mi)?.[1].trim();
  return mods.map(object).filter(({ modId }) => string(modId)).map(({ modId, displayName, version }) => ({
    file, modId: string(modId), name: string(displayName),
    version: version === "${file.jarVersion}" ? manifestVersion : string(version),
  }));
}

function configValue(data: unknown, key: string): unknown {
  if (Object.hasOwn(object(data), key)) return object(data)[key];
  return key.split(".").reduce((parent, part) => Object.hasOwn(object(parent), part)
    ? object(parent)[part] : undefined, data);
}

export async function analyzeOverlay(workspace: WorkspaceConfig, snapshot: Pick<Snapshot, "items" | "blocks" | "mods" | "configSpecs">) {
  const summary = empty();
  const sources = new Map<string, { root: string; path: string }>();
  let hasModsFolder = false;
  const folders = ["kubejs/startup_scripts", "config", "mods"];
  const roots = [...new Set([workspace.instancePath, workspace.packPath].filter((path): path is string => !!path))];
  for (const root of roots) {
    let path: string;
    try {
      path = realpathSync(root);
    } catch {
      summary.reconciliationIssues.push(`Could not open workspace folder ${root}.`);
      continue;
    }
    for (const prefix of ["", "overrides/"]) {
      for (const folder of folders) {
        const base = prefix + folder;
        if (!isWorkspaceDirectory(path, base)) continue;
        if (folder === "mods" && !prefix && (root === workspace.instancePath || !workspace.instancePath)) hasModsFolder = true;
        for (const file of workspaceFiles(path, base)) {
          sources.set(file.slice(prefix.length), { root: path, path: file });
        }
      }
    }
  }

  const liveMods = new Map((snapshot.mods ?? []).map((mod) => [mod.id, mod]));
  const isLive = liveRegistrations(snapshot);
  const diskMods = new Map<string, DiskMod[]>();
  const predictions = new Map<string, VirtualItem>();
  const configs = new Map<string, Snapshot["configSpecs"]>();
  let unresolvedJars = false;
  for (const spec of snapshot.configSpecs) {
    const path = `config/${spec.file.replaceAll("\\", "/").replace(/^config\//, "")}`;
    const entries = configs.get(path) ?? [];
    entries.push(spec);
    configs.set(path, entries);
  }
  for (const [file, source] of sources) {
    const path = join(source.root, source.path);
    try {
      if (file.startsWith("kubejs/startup_scripts/") && file.endsWith(".js")) {
        for (const item of registrations(readBounded(path, 2 * 1024 * 1024).toString("utf8"), source.path)) {
          predictions.set(`${item.kind}:${item.id}`, item);
        }
      }
      if (file.startsWith("config/") && configs.has(file) && /\.(json|toml)$/.test(file)) {
        const text = readBounded(path, 2 * 1024 * 1024).toString("utf8");
        const data: unknown = file.endsWith(".toml") ? Bun.TOML.parse(text) : JSON.parse(text);
        for (const { key, modId, defaultValue, liveValue, reloadScope } of configs.get(file) ?? []) {
          const disk = JSON.stringify(configValue(data, key) ?? defaultValue);
          const live = JSON.stringify(liveValue ?? defaultValue);
          if (disk === live) continue;
          summary.configDiffs.push({ file: source.path, key, modId, liveValue: live, diskValue: disk, reloadScope });
        }
      }
      if (/^mods\/[^/]+\.jar$/i.test(file)) {
        const mods = await jarMods(path, source.path);
        if (!mods.length) {
          unresolvedJars = true;
          summary.reconciliationIssues.push(`No supported mod metadata in ${source.path}.`);
        }
        for (const mod of mods) {
          const candidates = diskMods.get(mod.modId!) ?? [];
          candidates.push(mod);
          diskMods.set(mod.modId!, candidates);
        }
      }
    } catch {
      if (/^mods\/[^/]+\.jar$/i.test(file)) unresolvedJars = true;
      summary.reconciliationIssues.push(`Could not read ${source.path}.`);
    }
  }
  summary.virtualItems = [...predictions.values()].filter((entry) => !isLive(entry));
  for (const [id, candidates] of diskMods) {
    const live = liveMods.get(id);
    for (const mod of candidates) {
      if (!live || (live.version && mod.version && live.version !== mod.version)) {
        summary.modJarChanges.push({ ...mod, status: "added" });
      }
    }
  }
  for (const [id, mod] of liveMods) {
    const candidates = diskMods.get(id) ?? [];
    const replaced = candidates.length > 0 && mod.version &&
      candidates.every((candidate) => candidate.version && candidate.version !== mod.version);
    const removed = hasModsFolder && !unresolvedJars && !candidates.length &&
      !["minecraft", "java", "neoforge", "forge", "fabricloader"].includes(id);
    if (replaced || removed) {
      const file = mod.jarFile ?? `${id}${mod.version ? "-" + mod.version : ""}.jar`;
      summary.modJarChanges.push({ file, modId: id, name: mod.name, version: mod.version, status: "removed" });
    }
  }
  return { summary, predictions: [...predictions.values()] };
}

function liveRegistrations(snapshot: Pick<Snapshot, "items" | "blocks">) {
  const items = new Set(snapshot.items.map(({ id }) => id));
  const blocks = snapshot.blocks && new Set(snapshot.blocks.map(({ id }) => id));
  return ({ id, kind }: VirtualItem) => {
    if (kind === "block" && blocks) return blocks.has(id);
    return items.has(id) || (kind === "fluid" && items.has(`${id}_bucket`));
  };
}

export function reconcileOverlay(predictions: VirtualItem[], snapshot: Pick<Snapshot, "items" | "blocks">) {
  const isLive = liveRegistrations(snapshot);
  return predictions.filter((entry) => !isLive(entry)).map(
    ({ id, sourcePath }) => `${id} from ${sourcePath} is missing from the live snapshot.`,
  );
}
