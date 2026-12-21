import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { Loader, PakkuProject, PakkuSummary, WorkspaceConfig } from "@lodestone/protocol";
import { object, readJson, string, writeJson } from "./local-json";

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
  loader: Loader | null;
  jarProjects: Map<string, string>;
  aliases: Map<string, string>;
};

const projectId = (value: unknown) => typeof value === "number" ? String(value) : string(value);
export const normalizeModId = (id: string) => id.toLowerCase().replace(/[-_ ]/g, "");

export function readPakkuPack(packPath: string | null): PakkuPack {
  const jarProjects = new Map<string, string>();
  const aliases = new Map<string, string>();
  if (!packPath) return { detected: false, packPath, projectCount: 0, hasManifest: false, hasLockfile: false, projects: [], mods: [], loader: null, jarProjects, aliases };
  const manifest = join(packPath, "pakku.json");
  const lock = join(packPath, "pakku-lock.json");
  const config = readPackFile(manifest);
  const locked = readPackFile(lock);
  const hasManifest = existsSync(manifest);
  const hasLockfile = existsSync(lock);
  const minecraftVersions = list(config.mc_versions ?? locked.mc_versions).flatMap((value) => string(value) ?? []);
  const loaders = Object.fromEntries(Object.entries({ ...object(locked.loaders), ...object(config.loaders) })
    .flatMap(([key, value]) => typeof value === "string" ? [[key, value]] : []));
  const projectOverrides = object(config.projects);
  const loader = loaders.neoforge ? "neoforge" : loaders.fabric ? "fabric" : null;
  const projects = list(locked.projects).map(object);
  const platformIds = new Map<string, string>();
  const lockIds = new Map<string, string>();
  const entries = projects.flatMap((project) => {
    const id = platformValue(project.slug) ?? string(project.pakku_id);
    if (!id) return [];
    const key = string(project.pakku_id);
    if (key) lockIds.set(key, id);
    for (const platform of platforms) {
      const remoteId = projectId(object(project.id)[platform]);
      if (remoteId) platformIds.set(`${platform}:${remoteId}`, id);
      const slug = string(object(project.slug)[platform]);
      if (slug && string(project.type)?.toUpperCase() === "MOD") aliases.set(normalizeModId(slug), id);
    }
    const files = list(project.files).map(object);
    for (const file of files) {
      const name = string(file.file_name);
      if (name && string(project.type)?.toUpperCase() === "MOD") jarProjects.set(name.toLowerCase(), id);
    }
    return [{ id, project, files }];
  });
  const configuredIds = new Set<string>();
  const details: PakkuProject[] = entries.map(({ id, project, files }) => {
    const keys = projectKeys(id, project);
    const configured = keys.filter((key) => Object.hasOwn(projectOverrides, key));
    for (const key of configured) configuredIds.add(key);
    const settings = object(projectOverrides[configured[0]]);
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
    const sources = projectSources(project, files);
    const first = files[0];
    const fileName = string(first?.file_name);
    const version = fileName && versionFromFileName(fileName, [...minecraftVersions, ...list(first?.mc_versions)]);
    return { id, name: platformValue(project.name), type: string(settings.type ?? project.type)?.toUpperCase(),
      side: (string(settings.side) ?? string(project.side))?.toLowerCase(), fileName,
      modrinthSlug: string(object(project.slug).modrinth), curseforgeSlug: string(object(project.slug).curseforge),
      source: sources.join(", ") || undefined, version: version || projectId(first?.id),
      dependencies: [...new Set(dependencies)] };
  });
  for (const [id, settings] of Object.entries(projectOverrides)) {
    if (configuredIds.has(id)) continue;
    const project = object(settings);
    details.push({ id, type: string(project.type)?.toUpperCase(), side: string(project.side)?.toLowerCase() });
  }
  const overrideRoot = join(packPath, "overrides");
  const overrides = Array.isArray(config.overrides)
    ? config.overrides.flatMap((value) => string(value) ?? [])
    : lstatSync(overrideRoot, { throwIfNoEntry: false })?.isDirectory()
      ? readdirSync(overrideRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
      : [];
  return { detected: hasManifest || hasLockfile, hasManifest, hasLockfile, packPath, overrides,
    projectCount: details.length, projects: details, mods: details.filter(({ type }) => type === "MOD"),
    target: string(config.target) ?? string(locked.target), mcVersions: minecraftVersions, loaders,
    overrideDirs: ["overrides", "client_overrides", "server_overrides"]
      .flatMap((key) => list(config[key]).flatMap((value) => string(value) ?? [])),
    name: string(config.name), version: string(config.version), author: string(config.author),
    minecraftVersion: minecraftVersions[0], loader, jarProjects, aliases };
}

function projectKeys(id: string, project: Record<string, unknown>) {
  return [id, ...platforms.flatMap((platform) => [
    string(object(project.slug)[platform]), projectId(object(project.id)[platform]),
  ]), string(project.pakku_id)].filter((key): key is string => !!key);
}

function projectSources(project: Record<string, unknown>, files: Record<string, unknown>[]) {
  return [...new Set([
    ...files.flatMap((file) => string(file.type) ?? []),
    ...platforms.filter((platform) => object(project.slug)[platform] || object(project.id)[platform]),
  ])];
}

function readManifest(packPath: string | null) {
  if (!packPath) throw new Error("Set the pack source folder first.");
  const path = join(packPath, "pakku.json");
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("The pack source folder must contain a regular pakku.json file.");
  }
  const config = readJson(path);
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("pakku.json must contain a JSON object.");
  }
  return { path, config: object(config) };
}

export function updatePakkuMetadata(packPath: string | null, body: Record<string, unknown>) {
  const { path, config } = readManifest(packPath);
  let changed = false;
  for (const key of ["name", "version", "author"]) {
    if (!Object.hasOwn(body, key)) continue;
    const value = body[key];
    if (typeof value !== "string" || /[\x00-\x1f]/.test(value)) {
      throw new Error("Enter valid pack metadata.");
    }
    const next = value.trim();
    if (config[key] !== next) {
      config[key] = next;
      changed = true;
    }
  }
  if (Object.hasOwn(body, "overrides")) {
    const { overrides } = body;
    if (!Array.isArray(overrides)) throw new Error("Enter a list of override directory paths.");
    config.overrides = overrides.map((value: unknown) => {
      const directory = typeof value === "string" ? value.trim() : "";
      const segments = directory.split(/[\\/]/);
      if (!directory || /[\x00-\x1f]/.test(directory) || /^(?:[\\/]|[a-z]:)/i.test(directory)
        || segments.includes("..") || !segments.some((part) => part && part !== ".")) {
        throw new Error("Enter relative override directory paths without parent segments.");
      }
      return directory;
    });
    changed = true;
  }
  if (changed) writeJson(path, config);
  return pakkuSummary(packPath);
}

export function updatePakkuProjectSide(packPath: string | null, { id, side }: Record<string, unknown>) {
  if (typeof id !== "string" || !id.trim() || (side !== "BOTH" && side !== "CLIENT" && side !== "SERVER")) {
    throw new Error("Enter a project ID and a valid side.");
  }
  const { path, config } = readManifest(packPath);
  const projects = object(config.projects);
  if (config.projects !== undefined && projects !== config.projects) {
    throw new Error("The projects field in pakku.json must contain a JSON object.");
  }
  const locked = readPackFile(join(dirname(path), "pakku-lock.json"));
  const project = list(locked.projects).map(object).find((project) => {
    const key = platformValue(project.slug) ?? string(project.pakku_id);
    return key && projectKeys(key, project).includes(id);
  });
  const primary = project && (platformValue(project.slug) ?? string(project.pakku_id));
  const key = project && primary ? projectKeys(primary, project).find((key) => Object.hasOwn(projects, key)) ?? primary : id;
  if (!project && !Object.hasOwn(projects, key)) throw new Error("Pakku project not found.");
  const existing = Object.hasOwn(projects, key) ? projects[key] : undefined;
  if (existing !== undefined && object(existing) !== existing) {
    throw new Error("The Pakku project settings must contain a JSON object.");
  }
  config.projects = { ...projects, [key]: { ...object(existing), side } };
  writeJson(path, config);
  return pakkuSummary(packPath);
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
