import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { Loader, PakkuSummary, WorkspaceConfig } from "@lodestone/protocol";
import { object, readJson, string } from "./local-json";

const platforms = ["modrinth", "curseforge"];

function platformValue(value: unknown) {
  return string(value) ?? platforms.map((platform) => string(object(value)[platform])).find(Boolean);
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function readPackFile(path: string) {
  try {
    return object(readJson(path));
  } catch (error) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

type PakkuPack = PakkuSummary & {
  name?: string;
  version?: string;
  author?: string;
  minecraftVersion?: string;
  loader: Loader | null;
  jarProjects: Map<string, string>;
  aliases: Map<string, string>;
};

const projectId = (value: unknown) => typeof value === "number" ? String(value) : string(value);
export const normalizeModId = (id: string) => id.toLowerCase().replace(/[-_ ]/g, "");

export function readPakkuPack(packPath: string | null): PakkuPack {
  const jarProjects = new Map<string, string>();
  const aliases = new Map<string, string>();
  if (!packPath) return { detected: false, packPath, projectCount: 0, mods: [], loader: null, jarProjects, aliases };
  const manifest = join(packPath, "pakku.json");
  const lock = join(packPath, "pakku-lock.json");
  const config = readPackFile(manifest);
  const locked = readPackFile(lock);
  const minecraftVersions = list(locked.mc_versions).flatMap((value) => string(value) ?? []);
  const loaders = object(locked.loaders);
  const loader = loaders.neoforge ? "neoforge" : loaders.fabric ? "fabric" : null;
  const projects = list(locked.projects).map(object);
  const platformIds = new Map<string, string>();
  const lockIds = new Map<string, string>();
  const entries = projects.flatMap((project) => {
    const id = platformValue(project.slug) ?? string(project.pakku_id);
    if (!id || string(project.type)?.toUpperCase() !== "MOD") return [];
    const key = string(project.pakku_id);
    if (key) lockIds.set(key, id);
    for (const platform of platforms) {
      const remoteId = projectId(object(project.id)[platform]);
      if (remoteId) platformIds.set(`${platform}:${remoteId}`, id);
      const slug = string(object(project.slug)[platform]);
      if (slug) aliases.set(normalizeModId(slug), id);
    }
    const files = list(project.files).map(object);
    for (const file of files) {
      const name = string(file.file_name);
      if (name) jarProjects.set(name.toLowerCase(), id);
    }
    return [{ id, project, files }];
  });
  const mods = entries.map(({ id, project, files }) => {
    const dependencies = files.flatMap((file) => list(file.required_dependencies).flatMap((raw) => {
      const dependency = object(raw);
      const platform = string(dependency.type) ?? string(file.type);
      const key = projectId(raw) ?? projectId(dependency.id) ?? projectId(object(dependency.id)[platform ?? ""]);
      const resolved = key && (platformIds.get(`${platform}:${key}`) ?? lockIds.get(key));
      return resolved && resolved !== id ? [resolved] : [];
    }));
    for (const link of list(project.pakku_links)) {
      const key = string(link);
      const dependency = key && lockIds.get(key);
      if (dependency && dependency !== id) dependencies.push(dependency);
    }
    const sources = [...new Set(files.flatMap((file) => string(file.type) ?? []))];
    const first = files[0];
    const fileName = string(first?.file_name);
    const version = fileName && versionFromFileName(fileName, [...minecraftVersions, ...list(first?.mc_versions)]);
    return { id, name: platformValue(project.name), side: string(project.side)?.toLowerCase(),
      source: sources.join(", ") || undefined, version: version || projectId(first?.id),
      dependencies: [...new Set(dependencies)] };
  });
  return { detected: existsSync(manifest) || existsSync(lock), packPath, projectCount: projects.length, mods,
    name: string(config.name), version: string(config.version), author: string(config.author),
    minecraftVersion: minecraftVersions[0], loader, jarProjects, aliases };
}

export function versionFromFileName(file: string, minecraftVersions: unknown[]) {
  const parts = file.replace(/\.(jar|zip)$/i, "").split(/[-_+ ]+/);
  const versions = parts.map((part, index) => ({ value: part.replace(/^v/i, ""), index }))
    .filter(({ value }) => /^\d+(?:\.\d+)*[a-z\d.]*$/i.test(value));
  const version = versions.find(({ value }) => !minecraftVersions.includes(value)) ?? versions[0];
  if (!version) return;
  const suffix = parts[version.index + 1]?.match(/^(?:alpha|beta|rc|snapshot)[.\d]*$/i);
  return suffix ? `${version.value}-${suffix[0]}` : version.value;
}

export function pakkuSummary(packPath: string | null): PakkuSummary {
  const { jarProjects: _files, aliases: _aliases, ...summary } = readPakkuPack(packPath);
  return summary;
}

function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`));
}

export function syncOverrides({ packPath, instancePath }: WorkspaceConfig) {
  if (!packPath || !instancePath) throw new Error("Set both workspace paths first.");
  const pack = realpathSync(packPath);
  const source = join(pack, "overrides");
  const target = realpathSync(instancePath);
  if (pack === target || contains(source, target) || contains(target, source)) {
    throw new Error("Use separate pack and instance folders outside the overrides folder.");
  }
  const files: [string, string][] = [];
  function scan(from: string, to: string) {
    if (!lstatSync(from).isDirectory()) throw new Error("Overrides must be a regular folder.");
    const existingFolder = lstatSync(to, { throwIfNoEntry: false });
    if (existingFolder && !existingFolder.isDirectory()) throw new Error("An override folder conflicts with an instance entry.");
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (/^(\.lodestone|\.git)$/i.test(entry.name)) continue;
      const input = join(from, entry.name);
      const output = join(to, entry.name);
      if (entry.isDirectory()) scan(input, output);
      else if (entry.isFile()) {
        const existing = lstatSync(output, { throwIfNoEntry: false });
        if (existing && (!existing.isFile() || existing.nlink > 1)) {
          throw new Error("An override file conflicts with an instance entry.");
        }
        files.push([input, output]);
      }
    }
  }
  scan(source, target);
  for (const [from, to] of files) {
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
  return { copied: files.length };
}
