import { createHash } from "node:crypto";
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { BRIDGE_CONNECTION_FILE, type CreatePrismInstanceRequest, type PrismGroupSummary, type PrismInstance, type PrismListResponse, type UpdatePrismInstanceRequest } from "@lodestone/protocol";
import { object, readJson, string, writeJson } from "./local-json";

const loaderIds = { fabric: "net.fabricmc.fabric-loader", neoforge: "net.neoforged" };

export const prismFlatpakId = "org.prismlauncher.PrismLauncher";
export const prismFlatpakCommand = `flatpak run ${prismFlatpakId}`;

export async function detectPrismExecutable() {
  const executable = Bun.which("prismlauncher");
  if (executable) return executable;
  for (const path of ["/usr/bin/prismlauncher", "/usr/local/bin/prismlauncher"]) {
    try {
      if (!statSync(path).isFile()) continue;
      accessSync(path, constants.X_OK);
      return path;
    } catch {}
  }
  const flatpak = Bun.which("flatpak");
  if (flatpak) {
    try {
      const probe = Bun.spawn([flatpak, "info", prismFlatpakId], {
        stdout: "ignore", stderr: "ignore", signal: AbortSignal.timeout(2000),
      });
      if (await probe.exited === 0) return prismFlatpakCommand;
    } catch {}
  }
  return null;
}

function detectPrismRoot() {
  return [".local/share/PrismLauncher", ".var/app/org.prismlauncher.PrismLauncher/data/PrismLauncher"]
    .map((path) => join(homedir(), path)).find((path) => existsSync(join(path, "instances"))) ?? null;
}

function readGroups(folder: string) {
  return object(readJson(join(folder, "instgroups.json")));
}

export async function listPrismInstances(custom: string | null): Promise<PrismListResponse> {
  const detectedRoot = detectPrismRoot();
  const root = custom ?? detectedRoot;
  const groups = readInstances(root);
  return { root, groups, detectedRoot, detectedExecutable: await detectPrismExecutable() };
}

function listWorlds(instancePath: string) {
  try {
    return readdirSync(join(instancePath, "saves"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory()).map(({ name }) => name).sort((a, b) => a.localeCompare(b));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
}

function readInstances(root: string | null): PrismGroupSummary[] {
  const groups = new Map<string | null, PrismGroupSummary>();
  if (!root || !existsSync(join(root, "instances"))) return [];
  const folder = join(root, "instances");
  const membership = new Map<string, string>();
  const builtHashes = new Map<string, string>();
  for (const [name, value] of Object.entries(object(readGroups(folder).groups))) {
    groups.set(name, { name, instances: [] });
    const ids = object(value).instances;
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") membership.set(id, name);
  }
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    const cfg = join(path, "instance.cfg");
    if ((!entry.isDirectory() && !entry.isSymbolicLink()) || !existsSync(cfg)) continue;
    const settings = readSettings(readFileSync(cfg, "utf8"));
    const name = settings.get("name") || entry.name;
    let components: unknown;
    try {
      components = object(readJson(join(path, "mmc-pack.json"))).components;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    const versions = new Map((Array.isArray(components) ? components : []).map((value) => {
      const component = object(value);
      return [component.uid, string(component.version)];
    }));
    const loader = versions.has(loaderIds.fabric) ? "fabric" : versions.has(loaderIds.neoforge) ? "neoforge" : null;
    const instancePath = minecraftPath(path);
    const bridgePath = [instancePath, path].find((candidate) => existsSync(join(candidate, BRIDGE_CONNECTION_FILE)));
    const group = membership.get(entry.name) ?? null;
    const summary = groups.get(group) ?? { name: group, instances: [] };
    const minecraftVersion = versions.get("net.minecraft") ?? null;
    const mods = join(instancePath, "mods");
    const installed = bridgeFiles(mods);
    const built = installed.length && loader && minecraftVersion ? findBridgeJar(loader, minecraftVersion) : undefined;
    let bridgeOutdated: boolean | undefined;
    if (built) {
      const hash = builtHashes.get(built) ?? jarHash(built);
      builtHashes.set(built, hash);
      bridgeOutdated = installed.some((name) => jarHash(join(mods, name)) !== hash);
    }
    const instance: PrismInstance = {
      id: entry.name, name, instancePath: bridgePath ?? instancePath, hasBridge: !!bridgePath,
      worlds: listWorlds(instancePath),
      bridgeInstalled: installed.length > 0, bridgeOutdated,
      minMemoryMb: memoryValue(settings.get("MinMemAlloc")),
      maxMemoryMb: memoryValue(settings.get("MaxMemAlloc")),
      javaPath: settings.get("JavaPath"), notes: settings.get("notes"),
      minecraftVersion, loader,
      loaderVersion: loader ? versions.get(loaderIds[loader]) ?? null : null,
    };
    summary.instances.push(instance);
    groups.set(group, summary);
  }
  return [...groups.values()].map((group) => ({
    ...group, instances: group.instances.sort((a, b) => a.name.localeCompare(b.name)),
  }));
}

async function recommendedLoaderVersion(loader: keyof typeof loaderIds, minecraftVersion: string) {
  const url = `https://meta.prismlauncher.org/v1/${loaderIds[loader]}/index.json`;
  let versions: unknown;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (response.ok) versions = object(await response.json()).versions;
  } catch {
    // A user-supplied version can be used without access to the metadata server.
  }
  if (!Array.isArray(versions)) throw new Error("Could not load Prism metadata. Enter a loader version.");
  const compatible = versions.map(object).filter((entry) => {
    if (!string(entry.version)) return false;
    const requirements = Array.isArray(entry.requires) ? entry.requires.map(object) : [];
    return requirements.every(({ uid, equals }) => uid !== "net.minecraft" || !equals || equals === minecraftVersion);
  });
  const selected = compatible.find(({ recommended }) => recommended === true) ??
    compatible.find(({ type }) => type === "release") ?? compatible[0];
  const version = string(selected?.version);
  if (!version) throw new Error("No matching loader version found. Enter a loader version.");
  return version;
}

export async function createPrismInstance(custom: string | null, body: Record<string, unknown>) {
  const { name, minecraftVersion, loader, loaderVersion, group, installBridge, minMemoryMb, maxMemoryMb, linkAsActive } = body as Partial<CreatePrismInstanceRequest>;
  const versionPattern = /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,63}$/;
  if (typeof name !== "string" || !name.trim() || name.length > 80 || /[\\/\x00-\x1f]/.test(name) ||
      typeof minecraftVersion !== "string" || !versionPattern.test(minecraftVersion) ||
      (loader !== "fabric" && loader !== "neoforge") ||
      (loaderVersion !== undefined && (typeof loaderVersion !== "string" || !versionPattern.test(loaderVersion))) ||
      (group !== undefined && !validGroup(group)) ||
      (installBridge !== undefined && typeof installBridge !== "boolean") ||
      (linkAsActive !== undefined && typeof linkAsActive !== "boolean")) {
    throw new Error("Enter a valid instance name, Minecraft version, loader, and group.");
  }
  const id = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!id) throw new Error("Use at least one letter or number in the instance name.");
  const root = custom ?? detectPrismRoot();
  if (!root || !existsSync(root)) throw new Error("Set a valid Prism Launcher folder first.");
  const settings = memorySettings(minMemoryMb, maxMemoryMb);
  const jar = installBridge ? bridgeJar(loader, minecraftVersion) : undefined;
  const version = loaderVersion ?? await recommendedLoaderVersion(loader, minecraftVersion);
  const instances = join(root, "instances");
  mkdirSync(instances, { recursive: true });
  const path = join(instances, id);
  mkdirSync(path);
  try {
    mkdirSync(minecraftPath(path));
    writeFileSync(join(path, "instance.cfg"), editSettings("InstanceType=OneSix\niconKey=default\n", {
      name: name.trim(), ...settings,
    }));
    writeJson(join(path, "mmc-pack.json"), { formatVersion: 1, components: [
      { uid: "net.minecraft", version: minecraftVersion, important: true },
      { uid: loaderIds[loader], version, dependencyOnly: false },
    ] });
    if (jar) copyBridge(path, jar);
    if (group?.trim()) setGroup(instances, id, group.trim());
  } catch (error) {
    rmSync(path, { recursive: true, force: true });
    throw error;
  }
  return { id, name: name.trim(), minecraftVersion, loader, loaderVersion: version,
    worlds: [], hasBridge: false, bridgeInstalled: !!jar, minMemoryMb, maxMemoryMb, instancePath: minecraftPath(path) } satisfies PrismInstance;
}

export class PrismNotFound extends Error {}

export function minecraftPath(path: string) {
  const hidden = join(path, ".minecraft");
  const visible = join(path, "minecraft");
  return !existsSync(visible) && existsSync(hidden) ? hidden : visible;
}

function files(path: string) {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isFile() || (entry.isSymbolicLink() && statSync(join(path, entry.name), { throwIfNoEntry: false })?.isFile()))
      .map(({ name }) => name);
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return [];
    throw error;
  }
}

function bridgeFiles(folder: string) {
  return files(folder).filter((name) => /^lodestone_bridge-.*\.jar$/.test(name));
}

function jarHash(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function findBridgeJar(loader: keyof typeof loaderIds, minecraftVersion: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,63}$/.test(minecraftVersion)) return;
  const lib = resolve(import.meta.dir, "../../bridge/versions", `${minecraftVersion}-${loader}/build/libs`);
  const jars = bridgeFiles(lib).filter((name) => name.endsWith(`-${loader}.jar`) &&
    !/-(?:sources|dev)-[^-]+\.jar$/.test(name));
  return jars.map((name) => ({ path: join(lib, name), modified: statSync(join(lib, name)).mtimeMs }))
    .sort((a, b) => b.modified - a.modified || b.path.localeCompare(a.path))[0]?.path;
}

function bridgeJar(loader: keyof typeof loaderIds, minecraftVersion: string) {
  const jar = findBridgeJar(loader, minecraftVersion);
  if (!jar) throw new PrismNotFound(`Build the Lodestone Bridge JAR for Minecraft ${minecraftVersion} and ${loader} first.`);
  return jar;
}

function copyBridge(path: string, jar: string) {
  const mods = join(minecraftPath(path), "mods");
  mkdirSync(mods, { recursive: true });
  const jarPath = join(mods, basename(jar));
  const temp = `${jarPath}.${crypto.randomUUID()}.tmp`;
  try {
    copyFileSync(jar, temp);
    for (const name of bridgeFiles(mods)) {
      if (name !== basename(jar)) rmSync(join(mods, name), { force: true });
    }
    renameSync(temp, jarPath);
  } finally {
    rmSync(temp, { force: true });
  }
  return { installed: true, jarPath } as const;
}

export function findPrismInstance(custom: string | null, dir: unknown) {
  const root = custom ?? detectPrismRoot();
  const groups = readInstances(root);
  if (typeof dir !== "string" || !dir) throw new Error("Select a valid Prism instance.");
  if (root) for (const { instances } of groups) {
    for (const instance of instances) {
      const folder = join(root, "instances", instance.id);
      if ([instance.id, folder, instance.instancePath, minecraftPath(folder)].includes(dir)) return { root, folder, instance };
    }
  }
  throw new PrismNotFound("Select an instance from the Prism Data Directory.");
}

export function installBridgeToInstance(custom: string | null, dir: unknown) {
  const { folder, instance } = findPrismInstance(custom, dir);
  if (!instance.loader) throw new Error("The instance must use Fabric or NeoForge.");
  if (!instance.minecraftVersion) throw new Error("The instance must specify a Minecraft version.");
  return copyBridge(folder, bridgeJar(instance.loader, instance.minecraftVersion));
}

const settingLine = /^(\s*([^#;=\s]+)[ \t]*=[ \t]*)(.*)$/;
const escaped = { "\\": "\\", "\n": "n", "\t": "t", "\r": "r", '"': '"' };

function modernConfig(cfg: string) {
  return /^\s*ConfigVersion\s*=/m.test(cfg);
}

function readSettings(cfg: string) {
  const modern = modernConfig(cfg);
  const settings = new Map<string, string>();
  for (const line of cfg.split(/\r?\n/)) {
    const match = settingLine.exec(line);
    if (!match) continue;
    const [, , key, raw] = match;
    let value = raw.trim();
    if (!modern) value = value.replace(/(?<!\\)#.*$/, "").trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    if (modern && value.startsWith("@@")) value = value.slice(1);
    value = value.replace(/\\(x[0-9a-f]{1,4}|.)/gi, (original, code: string) => {
      if (modern && code.startsWith("x") && code.length > 1) return String.fromCharCode(parseInt(code.slice(1), 16));
      return Object.entries(escaped).find(([, escape]) => escape === code)?.[0] ?? (modern ? original : code);
    });
    settings.set(key, value);
  }
  return settings;
}

function editSettings(cfg: string, settings: Record<string, string | number>) {
  const modern = modernConfig(cfg);
  const values = new Map(Object.entries(settings).map(([key, raw]) => {
    let value = String(raw).replace(/\r\n?/g, "\n");
    value = value.replace(/[\\\n\t"]/g, (char) => !modern && char === '"' ? char : "\\" + escaped[char as keyof typeof escaped]);
    if (modern && value.startsWith("@")) value = "@" + value;
    if (!modern) value = value.replaceAll("#", "\\#");
    if (/[;=,]/.test(value) || (modern && (/^\s|\s$/.test(value) || value.includes('"')))) value = '"' + value + '"';
    return [key, value];
  }));
  const present = new Set<string>();
  const lines = cfg.split(/(\r?\n)/);
  let insertAt = lines.length - 1;
  for (let index = 0; index < lines.length; index += 2) {
    const line = lines[index];
    if (/^\s*\[/.test(line) && !/^\s*\[General\]/.test(line)) {
      insertAt = index;
      break;
    }
    const match = settingLine.exec(line);
    if (!match || !values.has(match[2])) continue;
    present.add(match[2]);
    lines[index] = match[1] + values.get(match[2]);
  }
  const newline = cfg.includes("\r\n") ? "\r\n" : "\n";
  const added = [...values].filter(([key]) => !present.has(key)).map(([key, value]) => `${key}=${value}${newline}`).join("");
  if (added && insertAt === lines.length - 1 && lines[insertAt]) {
    lines[insertAt] += newline + added;
  } else if (added) {
    lines.splice(insertAt, 0, added);
  }
  return lines.join("");
}

function memoryValue(value: string | undefined) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 && number <= 2147483647 ? number : undefined;
}

function memorySettings(min: unknown, max: unknown, currentMin?: number, currentMax?: number): Record<string, string | number> {
  const settings: Record<string, string | number> = {};
  if (min === undefined && max === undefined) return settings;
  for (const [key, value] of [["MinMemAlloc", min], ["MaxMemAlloc", max]] as const) {
    if (value === undefined) continue;
    if (typeof value !== "number" || memoryValue(String(value)) === undefined) {
      throw new Error("Enter a positive whole number for RAM in MB.");
    }
    settings[key] = value;
  }
  const low = (min as number | undefined) ?? currentMin;
  const high = (max as number | undefined) ?? currentMax;
  if (low !== undefined && high !== undefined && low > high) throw new Error("Min RAM must be at most Max RAM.");
  settings.OverrideMemory = "true";
  return settings;
}

export function validGroup(group: unknown): group is string {
  return typeof group === "string" && group.length <= 80 && !/[\x00-\x1f]/.test(group);
}

function setGroup(folder: string, id: string, group: string | undefined) {
  const path = join(folder, "instgroups.json");
  const original = readGroups(folder);
  const groups = { ...object(original.groups) };
  for (const [name, value] of Object.entries(groups)) {
    const old = object(value);
    if (name !== group && Array.isArray(old.instances) && old.instances.includes(id)) {
      groups[name] = { ...old, instances: old.instances.filter((instance) => instance !== id) };
    }
  }
  const old = group && Object.hasOwn(groups, group) ? object(groups[group]) : {};
  const ids = Array.isArray(old.instances) ? old.instances : [];
  writeJson(path, {
    ...original, formatVersion: "1",
    groups: group ? { ...groups, [group]: { hidden: false, ...old, instances: [...new Set([...ids, id])] } } : groups,
  });
}

export function updatePrismInstance(custom: string | null, body: Record<string, unknown>) {
  const { dir, name, group, minMemoryMb, maxMemoryMb, javaPath, notes } = body as Partial<UpdatePrismInstanceRequest>;
  if (name !== undefined && (typeof name !== "string" || !name.trim() || name.length > 80 || /[\x00-\x1f]/.test(name))) {
    throw new Error("Enter a valid display name.");
  }
  if (group !== undefined && group !== null && !validGroup(group)) throw new Error("Enter a valid Prism group.");
  if (javaPath !== undefined && (typeof javaPath !== "string" || /[\x00-\x1f]/.test(javaPath))) throw new Error("Enter a valid Java path.");
  if (notes !== undefined && (typeof notes !== "string" || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(notes))) {
    throw new Error("Enter valid notes.");
  }

  const { folder, instance } = findPrismInstance(custom, dir);
  const settings = memorySettings(minMemoryMb, maxMemoryMb, instance.minMemoryMb, instance.maxMemoryMb);
  if (name !== undefined) settings.name = name.trim();
  if (javaPath !== undefined) {
    settings.JavaPath = javaPath.trim();
    settings.OverrideJavaLocation = "true";
  }
  if (notes !== undefined) settings.notes = notes;
  const cfg = join(folder, "instance.cfg");
  const original = readFileSync(cfg, "utf8");
  const updated = editSettings(original, settings);
  if (updated !== original) writeConfig(cfg, updated);
  try {
    if (group !== undefined) setGroup(join(folder, ".."), instance.id, group?.trim());
  } catch (error) {
    if (updated !== original) writeConfig(cfg, original);
    throw error;
  }
  return { updated: true };
}

function writeConfig(path: string, content: string) {
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(temp, content, { flag: "wx", mode: statSync(path).mode });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
