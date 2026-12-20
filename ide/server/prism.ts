import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BRIDGE_CONNECTION_FILE, type CreatePrismInstanceRequest, type PrismGroupSummary, type PrismInstance } from "@lodestone/protocol";
import { object, readJson, string, writeJson } from "./local-json";

const loaderIds = { fabric: "net.fabricmc.fabric-loader", neoforge: "net.neoforged" };

export function detectPrismRoot(custom: string | null) {
  if (custom) return custom;
  return [".local/share/PrismLauncher", ".var/app/org.prismlauncher.PrismLauncher/data/PrismLauncher"]
    .map((path) => join(homedir(), path)).find((path) => existsSync(join(path, "instances"))) ?? null;
}

function readGroups(folder: string) {
  return object(readJson(join(folder, "instgroups.json")));
}

export function listPrismInstances(custom: string | null) {
  const root = detectPrismRoot(custom);
  const groups = new Map<string | null, PrismGroupSummary>();
  if (!root || !existsSync(join(root, "instances"))) return { root, groups: [] };
  const folder = join(root, "instances");
  const membership = new Map<string, string>();
  for (const [name, value] of Object.entries(object(readGroups(folder).groups))) {
    groups.set(name, { name, instances: [] });
    const ids = object(value).instances;
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") membership.set(id, name);
  }
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    const cfg = join(path, "instance.cfg");
    if ((!entry.isDirectory() && !entry.isSymbolicLink()) || !existsSync(cfg)) continue;
    const name = readFileSync(cfg, "utf8").match(/^name=(.*)$/m)?.[1]?.trim() || entry.name;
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
    const instancePath = existsSync(join(path, "minecraft")) ? join(path, "minecraft")
      : existsSync(join(path, ".minecraft")) ? join(path, ".minecraft") : join(path, "minecraft");
    const bridgePath = [instancePath, path].find((candidate) => existsSync(join(candidate, BRIDGE_CONNECTION_FILE)));
    const group = membership.get(entry.name) ?? null;
    const summary = groups.get(group) ?? { name: group, instances: [] };
    const instance: PrismInstance = {
      id: entry.name, name, instancePath: bridgePath ?? instancePath, hasBridge: !!bridgePath,
      minecraftVersion: versions.get("net.minecraft") ?? null, loader,
      loaderVersion: loader ? versions.get(loaderIds[loader]) ?? null : null,
    };
    summary.instances.push(instance);
    groups.set(group, summary);
  }
  return { root, groups: [...groups.values()].map((group) => ({
    ...group, instances: group.instances.sort((a, b) => a.name.localeCompare(b.name)),
  })) };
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
  const { name, minecraftVersion, loader, loaderVersion, group } = body as Partial<CreatePrismInstanceRequest>;
  const versionPattern = /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,63}$/;
  if (typeof name !== "string" || !name.trim() || name.length > 80 || /[\\/\x00-\x1f]/.test(name) ||
      typeof minecraftVersion !== "string" || !versionPattern.test(minecraftVersion) ||
      (loader !== "fabric" && loader !== "neoforge") ||
      (loaderVersion !== undefined && (typeof loaderVersion !== "string" || !versionPattern.test(loaderVersion))) ||
      (group !== undefined && (typeof group !== "string" || group.length > 80 || /[\x00-\x1f]/.test(group)))) {
    throw new Error("Enter a valid instance name, Minecraft version, loader, and group.");
  }
  const id = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!id) throw new Error("Use at least one letter or number in the instance name.");
  const root = detectPrismRoot(custom);
  if (!root || !existsSync(root)) throw new Error("Set a valid Prism Launcher folder first.");
  const version = loaderVersion ?? await recommendedLoaderVersion(loader, minecraftVersion);
  const instances = join(root, "instances");
  mkdirSync(instances, { recursive: true });
  const path = join(instances, id);
  const groupsFile = readGroups(instances);
  const groupName = group?.trim();
  mkdirSync(path);
  try {
    mkdirSync(join(path, "minecraft"));
    writeFileSync(join(path, "instance.cfg"), `InstanceType=OneSix\nname=${name.trim()}\niconKey=default\n`);
    writeJson(join(path, "mmc-pack.json"), { formatVersion: 1, components: [
      { uid: "net.minecraft", version: minecraftVersion, important: true },
      { uid: loaderIds[loader], version, dependencyOnly: false },
    ] });
    if (groupName) {
      const groups = object(groupsFile.groups);
      const old = Object.hasOwn(groups, groupName) ? object(groups[groupName]) : {};
      const ids = Array.isArray(old.instances) ? old.instances : [];
      writeJson(join(instances, "instgroups.json"), {
        ...groupsFile, formatVersion: groupsFile.formatVersion ?? "1",
        groups: { ...groups, [groupName]: { ...old, instances: [...new Set([...ids, id])] } },
      });
    }
  } catch (error) {
    rmSync(path, { recursive: true, force: true });
    throw error;
  }
  return { id, name: name.trim(), minecraftVersion, loader, loaderVersion: version,
    hasBridge: false, instancePath: join(path, "minecraft") } satisfies PrismInstance;
}
