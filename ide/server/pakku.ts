import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { PakkuLoader, PakkuProject, PakkuSummary, PakkuSyncResult, WorkspaceConfig } from "@lodestone/protocol";
import { instanceRelativePath } from "./files";
import { dataDir, object, readJson, string, writeJson } from "./local-json";

const platforms = ["modrinth", "curseforge"];
const targets = ["multiplatform", ...platforms];
const loaderNames = ["neoforge", "fabric", "forge", "quilt"] as const;
const clientOverrideDirs = ["overrides", ".pakku/overrides", "client-overrides", ".pakku/client-overrides"];
const overrideDirs = [...clientOverrideDirs, ".pakku/server-overrides"];

function isReleaseType(value: unknown) {
  return value === "release" || value === "beta" || value === "alpha";
}

function isDirectory(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function detectedOverrides(packPath: string, directories: string[]) {
  const hasPakkuDir = isDirectory(join(packPath, ".pakku"));
  return directories.filter((path) => (!path.startsWith(".pakku/") || hasPakkuDir) && isDirectory(join(packPath, path)));
}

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

type LockedPlatformFile = {
  platform: "modrinth" | "curseforge";
  id?: string;
  parentId?: string;
  name?: string;
  sha512?: string;
  mcVersions: unknown[];
  loaders: unknown[];
};

type PakkuPack = PakkuSummary & {
  loader: PakkuLoader | null;
  jarProjects: Map<string, string>;
  aliases: Map<string, string>;
  platformFiles: Map<string, LockedPlatformFile[]>;
};

const projectId = (value: unknown) => typeof value === "number" ? String(value) : string(value);
export const normalizeModId = (id: string) => id.toLowerCase().replace(/[-_ ]/g, "");

export function readPakkuPack(packPath: string | null): PakkuPack {
  const jarProjects = new Map<string, string>();
  const aliases = new Map<string, string>();
  const platformFiles = new Map<string, LockedPlatformFile[]>();
  if (!packPath) return { detected: false, packPath, projectCount: 0, hasManifest: false, hasLockfile: false, projects: [], mods: [], loader: null, jarProjects, aliases, platformFiles };
  const manifest = join(packPath, "pakku.json");
  const lock = join(packPath, "pakku-lock.json");
  const config = readPackFile(manifest);
  const locked = readPackFile(lock);
  const hasManifest = existsSync(manifest);
  const hasLockfile = existsSync(lock);
  const minecraftVersions = list(locked.mc_versions ?? config.mc_versions).flatMap((value) => string(value) ?? []);
  const loaders = Object.fromEntries(Object.entries(object(locked.loaders ?? config.loaders))
    .flatMap(([key, value]) => typeof value === "string" ? [[key, value]] : []));
  const projectOverrides = object(config.projects);
  const loader = loaderNames.find((name) => loaders[name]) ?? null;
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
    const platformEntries = files.flatMap((file): LockedPlatformFile[] => {
      if (file.type !== "modrinth" && file.type !== "curseforge") return [];
      return [{ platform: file.type, id: projectId(file.id), parentId: projectId(file.parent_id),
        name: string(file.file_name), sha512: string(object(file.hashes).sha512)?.toLowerCase(),
        mcVersions: list(file.mc_versions), loaders: list(file.loaders) }];
    });
    platformFiles.set(id, platformEntries);
    const modrinth = platformEntries.find((file) => file.platform === "modrinth");
    const curseforge = platformEntries.find((file) => file.platform === "curseforge");
    const modrinthSlug = string(object(project.slug).modrinth);
    const curseforgeSlug = string(object(project.slug).curseforge);
    const modrinthId = projectId(object(project.id).modrinth) ?? modrinth?.parentId;
    const curseforgeId = projectId(object(project.id).curseforge) ?? curseforge?.parentId;
    const modrinthKey = modrinthSlug ?? modrinthId;
    const first = files[0];
    const fileName = string(first?.file_name);
    const version = fileName && versionFromFileName(fileName, [...minecraftVersions, ...list(first?.mc_versions)]);
    return { id, name: platformValue(project.name), type: string(settings.type ?? project.type)?.toUpperCase(),
      side: (string(settings.side) ?? string(project.side))?.toLowerCase(), fileName,
      modrinthSlug, curseforgeSlug, modrinthId, curseforgeId,
      sha512: modrinth?.sha512, currentVersionId: (modrinth ?? curseforge)?.id,
      updateStrategy: configured.map((key) => string(object(projectOverrides[key]).update_strategy)).find(Boolean),
      modrinthUrl: modrinthKey ? modrinthProjectUrl(modrinthKey) : undefined,
      curseforgeUrl: curseforgeSlug ? `https://www.curseforge.com/minecraft/mc-mods/${encodeURIComponent(curseforgeSlug)}` : undefined,
      source: sources.join(", ") || undefined, version: version || projectId(first?.id),
      dependencies: [...new Set(dependencies)] };
  });
  for (const [id, settings] of Object.entries(projectOverrides)) {
    if (configuredIds.has(id)) continue;
    const project = object(settings);
    details.push({ id, type: string(project.type)?.toUpperCase(), side: string(project.side)?.toLowerCase(),
      updateStrategy: string(project.update_strategy) });
  }
  const publish = object(config.publish);
  return { detected: hasManifest || hasLockfile, hasManifest, hasLockfile, packPath,
    overrides: list(config.overrides).flatMap((value) => string(value) ?? []),
    detectedOverrideDirs: detectedOverrides(packPath, overrideDirs),
    projectCount: details.length, projects: details, mods: details.filter(({ type }) => type === "MOD"),
    target: string(locked.target) ?? string(config.target), mcVersions: minecraftVersions, loaders,
    overrideDirs: ["overrides", "client_overrides", "server_overrides"]
      .flatMap((key) => list(config[key]).flatMap((value) => string(value) ?? [])),
    name: string(config.name), version: string(config.version), author: string(config.author),
    description: typeof config.description === "string" ? config.description : undefined,
    publish: config.publish === publish ? {
      modrinth: string(publish.modrinth),
      curseforge: typeof publish.curseforge === "number" ? publish.curseforge : string(publish.curseforge),
      releaseType: isReleaseType(publish.release_type) ? publish.release_type : undefined,
      changelog: string(publish.changelog), metadata: string(publish.metadata),
    } : undefined,
    minecraftVersion: minecraftVersions[0], loader, jarProjects, aliases, platformFiles };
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

export function preparePakkuVersion(packPath: string | null, version: string) {
  if (!packPath || !lstatSync(join(packPath, "pakku.json"), { throwIfNoEntry: false })) return;
  const { path, config } = readManifest(packPath);
  return () => {
    if (config.version === version) return false;
    writeJson(path, { ...config, version });
    return true;
  };
}

export function updatePakkuMetadata(packPath: string | null, body: Record<string, unknown>) {
  const { path, config } = readManifest(packPath);
  const original = { ...config };
  for (const key of ["name", "version", "author"]) {
    if (!Object.hasOwn(body, key)) continue;
    const value = body[key];
    if (typeof value !== "string" || /[\x00-\x1f]/.test(value)) {
      throw new Error("Enter valid pack metadata.");
    }
    const next = value.trim();
    config[key] = next;
  }
  if (Object.hasOwn(body, "description")) {
    if (typeof body.description !== "string" || body.description.includes("\0")) {
      throw new Error("Enter a valid description.");
    }
    config.description = body.description.trim();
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
  }
  if (Object.hasOwn(body, "publish")) updatePublishConfig(config, body.publish);

  const lockPath = join(dirname(path), "pakku-lock.json");
  const lockFile = lstatSync(lockPath, { throwIfNoEntry: false });
  const updatesLock = ["target", "mcVersions", "loaders"].some((key) => Object.hasOwn(body, key));
  let lock: Record<string, unknown> | undefined;
  if (updatesLock && lockFile) {
    if (!lockFile.isFile()) throw new Error("pakku-lock.json must be a regular file.");
    const saved = readJson(lockPath);
    lock = object(saved);
    if (lock !== saved) throw new Error("pakku-lock.json must contain a JSON object.");
    if (Object.hasOwn(body, "target")) {
      if (typeof body.target !== "string" || !targets.includes(body.target.trim())) {
        throw new Error("Select a valid target platform.");
      }
      lock.target = body.target.trim();
    }
    if (Object.hasOwn(body, "mcVersions")) {
      if (!Array.isArray(body.mcVersions)) throw new Error("Enter a list of Minecraft versions.");
      lock.mc_versions = body.mcVersions.map((value) => requiredVersion(value, "Minecraft"));
    }
    if (Object.hasOwn(body, "loaders")) {
      const loaders = object(body.loaders);
      if (loaders !== body.loaders) throw new Error("Enter loader names and versions.");
      lock.loaders = Object.fromEntries(Object.entries(loaders).map(([name, version]) => [
        requiredVersion(name, "loader name"), requiredVersion(version, "loader"),
      ]));
    }
  }

  const changed = JSON.stringify(config) !== JSON.stringify(original);
  if (changed) writeJson(path, config);
  try {
    if (lock) writeJson(lockPath, lock);
  } catch (error) {
    if (changed) writeJson(path, original);
    throw error;
  }
  return pakkuSummary(packPath);
}

function requiredVersion(value: unknown, label: string) {
  const next = string(value);
  if (!next || /[\x00-\x1f]/.test(next)) throw new Error(`Enter a valid ${label} value.`);
  return next;
}

function updatePublishConfig(config: Record<string, unknown>, value: unknown) {
  const fields = object(value);
  if (fields !== value) throw new Error("Enter valid publish settings.");
  const publish = { ...object(config.publish) };
  for (const [field, key] of [
    ["modrinth", "modrinth"], ["curseforge", "curseforge"], ["releaseType", "release_type"],
    ["changelog", "changelog"], ["metadata", "metadata"],
  ]) {
    if (!Object.hasOwn(fields, field)) continue;
    const raw = fields[field];
    const input = field === "curseforge" && typeof raw === "number" && Number.isFinite(raw) ? String(raw) : raw;
    if (typeof input !== "string" || /[\x00-\x1f]/.test(input)) {
      throw new Error(`Enter a valid publish value for ${field}.`);
    }
    const next = input.trim();
    if (!next) {
      delete publish[key];
    } else {
      if (field === "releaseType" && !isReleaseType(next)) throw new Error("Select a valid release type.");
      publish[key] = field === "curseforge" && /^\d+$/.test(next) && Number.isSafeInteger(Number(next))
        ? Number(next) : next;
    }
  }
  if (Object.keys(publish).length) config.publish = publish;
  else delete config.publish;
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

export function modrinthProjectUrl(slug: string) {
  return `https://modrinth.com/project/${encodeURIComponent(slug)}`;
}

export function pakkuSummary(packPath: string | null): PakkuSummary {
  const { jarProjects: _files, aliases: _aliases, platformFiles: _platformFiles, ...summary } = readPakkuPack(packPath);
  return summary;
}

function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`));
}

function overridePaths(packPath: string, instancePath: string) {
  const pack = realpathSync(packPath);
  const sources = detectedOverrides(pack, clientOverrideDirs).map((path) => join(pack, path));
  const target = realpathSync(instancePath);
  if (pack === target || sources.some((source) => contains(source, target) || contains(target, source))) {
    throw new Error("Use separate pack and instance folders outside the overrides folder.");
  }
  return { sources, target };
}

// Sync only copies files. Keep deletions pending until the instance copy is gone.
export function overrideApplied(instancePath: string, path: string, deleted: boolean) {
  const relativePath = instanceRelativePath(path);
  if (relativePath === path) return false;
  if (!deleted) return true;
  let target = instancePath;
  for (const part of relativePath.split("/")) {
    target = join(target, part);
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (!stat) return true;
    if (!stat.isDirectory()) return false;
  }
  return false;
}

export function syncOverrides({ packPath, instancePath }: Pick<WorkspaceConfig, "packPath" | "instancePath">) {
  if (!packPath || !instancePath) throw new Error("Set both workspace paths first.");
  const { sources, target } = overridePaths(packPath, instancePath);
  const files = new Map<string, string>();
  const folders = new Set<string>();
  function scan(from: string, to: string) {
    if (!lstatSync(from).isDirectory()) throw new Error("Overrides must be a regular folder.");
    const existingFolder = lstatSync(to, { throwIfNoEntry: false });
    if (files.has(to) || (existingFolder && !existingFolder.isDirectory())) throw new Error("An override folder conflicts with an instance entry.");
    folders.add(to);
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (/^(\.lodestone|\.git)$/i.test(entry.name)) continue;
      const input = join(from, entry.name);
      const output = join(to, entry.name);
      if (entry.isDirectory()) scan(input, output);
      else if (entry.isFile()) {
        const existing = lstatSync(output, { throwIfNoEntry: false });
        if (folders.has(output) || (existing && (!existing.isFile() || existing.nlink > 1))) {
          throw new Error("An override file conflicts with an instance entry.");
        }
        files.set(output, input);
      }
    }
  }
  for (const source of sources) scan(source, target);
  for (const [to, from] of files) {
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
  return { copied: files.size };
}

const pendingDownloads = new Map<string, Promise<void>>();

function downloadableFile(value: unknown) {
  const file = object(value);
  const name = string(file.file_name);
  const address = string(file.url);
  const url = address?.startsWith("https://") ? URL.parse(address) : null;
  if (!name || name === "." || name === ".." || /[<>:"/\\|?*\x00-\x1f]/.test(name) ||
      !url || url.protocol !== "https:" || url.username || url.password) return;
  const hashes = object(file.hashes);
  const sha512 = string(hashes.sha512)?.toLowerCase();
  const sha1 = string(hashes.sha1)?.toLowerCase();
  const hash = sha512 && /^[a-f0-9]{128}$/.test(sha512) ? { algorithm: "sha512", value: sha512 }
    : sha1 && /^[a-f0-9]{40}$/.test(sha1) ? { algorithm: "sha1", value: sha1 } : undefined;
  const size = typeof file.size === "number" && Number.isSafeInteger(file.size) && file.size > 0 ? file.size : undefined;
  return { name, url, type: file.type, hash, size };
}

async function matchesFile(path: string, size?: number, hash?: { algorithm: string; value: string }) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isFile() || !info.size || (size !== undefined && info.size !== size)) return false;
  if (!hash) return true;
  const digest = createHash(hash.algorithm);
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest("hex") === hash.value;
}

async function downloadFile(file: NonNullable<ReturnType<typeof downloadableFile>>, path: string) {
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    const response = await fetch(file.url, {
      headers: { "User-Agent": "SodaSyrup/Lodestone (https://github.com/SodaSyrup/lodestone)" },
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok || !response.body) throw new Error(`Download returned HTTP ${response.status}.`);
    await Bun.write(temp, response);
    if (!await matchesFile(temp, file.size, file.hash)) throw new Error("Downloaded file does not match the lockfile.");
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export async function syncPakkuToInstance(packPath: string, targetInstancePath: string,
  onOutput: (message: string, stream: "stdout" | "stderr") => void): Promise<PakkuSyncResult> {
  const lock = object(readJson(join(packPath, "pakku-lock.json")));
  if (!Array.isArray(lock.projects)) throw new Error("pakku-lock.json must contain a projects array.");
  const { target } = overridePaths(packPath, targetInstancePath);
  const cache = resolve(dataDir, "download-cache");
  mkdirSync(cache, { recursive: true });
  const projects = lock.projects.map(object).filter((project) => string(project.side)?.toUpperCase() !== "SERVER");
  const result: PakkuSyncResult = { installed: 0, cached: 0, failed: [], overridesCopied: 0 };
  function fail(name: string, error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    result.failed.push({ name, reason });
    onOutput(`${name}: ${reason}`, "stderr");
  }
  onOutput(`Syncing ${projects.length} Pakku projects.`, "stdout");
  let next = 0;
  async function syncProjects() {
    while (next < projects.length) {
      const project = projects[next++];
      const files = list(project.files).flatMap((value) => downloadableFile(value) ?? []);
      const file = files.find(({ type }) => type === "modrinth") ?? files[0];
      const name = file?.name ?? platformValue(project.name) ?? platformValue(project.slug) ?? string(project.pakku_id) ?? "Pakku project";
      try {
        if (!file) throw new Error("No downloadable HTTPS file in the lockfile.");
        const type = string(project.type)?.toUpperCase();
        const folder = join(target, type === "RESOURCEPACK" ? "resourcepacks" : type === "SHADERPACK" ? "shaderpacks" : "mods");
        mkdirSync(folder, { recursive: true });
        if (!isDirectory(folder)) throw new Error("The instance content folder must be a regular folder.");
        const key = file.hash?.algorithm === "sha512" ? file.hash.value : createHash("sha256").update(file.url.href).digest("hex");
        const cachedPath = join(cache, key);
        const destination = join(folder, file.name);
        if (await matchesFile(cachedPath, file.size, file.hash)) {
          result.cached++;
        } else {
          let download = pendingDownloads.get(cachedPath);
          if (download) {
            await download;
            result.cached++;
          } else {
            onOutput(`Downloading ${name}.`, "stdout");
            download = downloadFile(file, cachedPath);
            pendingDownloads.set(cachedPath, download);
            try {
              await download;
            } finally {
              pendingDownloads.delete(cachedPath);
            }
          }
        }
        if (await matchesFile(destination, lstatSync(cachedPath).size, file.hash)) {
          onOutput(`Already installed ${name}.`, "stdout");
          continue;
        }
        const temp = `${destination}.${crypto.randomUUID()}.tmp`;
        try {
          copyFileSync(cachedPath, temp);
          renameSync(temp, destination);
        } finally {
          rmSync(temp, { force: true });
        }
        result.installed++;
        onOutput(`Installed ${name}.`, "stdout");
      } catch (error) {
        fail(name, error);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, projects.length) }, syncProjects));
  try {
    result.overridesCopied = syncOverrides({ packPath, instancePath: target }).copied;
  } catch (error) {
    fail("Overrides", error);
  }
  onOutput(`Pack sync complete. Installed ${result.installed}, cache hits ${result.cached}, overrides copied ${result.overridesCopied}, failed ${result.failed.length}.`, "stdout");
  return result;
}
