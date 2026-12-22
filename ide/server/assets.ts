import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { inflateRawSync } from "node:zlib";
import type { AssetSetupStatus, BlockModelElement, BlockModelFace, DetectedMinecraftJar, ResolvedBlockModel, WorkspaceConfig } from "@lodestone/protocol";
import { buildMinecraftFont } from "./mc-font";
import { object, string } from "./local-json";

type ZipEntry = { offset: number; packed: number; size: number; method: number };
type AssetSource = (path: string) => Buffer | undefined;
const archives = new Map<string, { stamp: string; entries?: Map<string, ZipEntry>; client?: boolean }>();
const maxAssetSize = 32 * 1024 * 1024;

function readBytes(fd: number, position: number, length: number) {
  const bytes = Buffer.alloc(length);
  for (let offset = 0; offset < length;) {
    const read = readSync(fd, bytes, offset, length - offset, position + offset);
    if (!read) throw new Error("Unexpected end of file.");
    offset += read;
  }
  return bytes;
}

function readZipIndex(path: string, size: number) {
  const fd = openSync(path, "r");
  try {
    const start = Math.max(0, size - 65_557);
    const tail = readBytes(fd, start, size - start);
    for (let end = tail.length - 22; end >= 0; end--) {
      if (tail.readUInt32LE(end) !== 0x06054b50 || end + 22 + tail.readUInt16LE(end + 20) !== tail.length) continue;
      const length = tail.readUInt32LE(end + 12);
      const offset = tail.readUInt32LE(end + 16);
      const count = tail.readUInt16LE(end + 10);
      if (tail.readUInt32LE(end + 4) || tail.readUInt16LE(end + 8) !== count ||
          length > maxAssetSize || offset + length > start + end) break;
      const directory = readBytes(fd, offset, length);
      const entries = new Map<string, ZipEntry>();
      let entry = 0;
      for (let index = 0; index < count; index++) {
        if (entry + 46 > length || directory.readUInt32LE(entry) !== 0x02014b50) throw new Error("Invalid ZIP directory.");
        const nameEnd = entry + 46 + directory.readUInt16LE(entry + 28);
        const next = nameEnd + directory.readUInt16LE(entry + 30) + directory.readUInt16LE(entry + 32);
        if (next > length) throw new Error("Invalid ZIP entry.");
        const method = directory.readUInt16LE(entry + 10);
        const name = directory.toString("utf8", entry + 46, nameEnd);
        const localOffset = directory.readUInt32LE(entry + 42);
        if (!name.endsWith("/") &&
            !(directory.readUInt16LE(entry + 8) & 1) &&
            (method === 0 || method === 8) && localOffset + 30 <= offset) {
          entries.set(name, { method, offset: localOffset, packed: directory.readUInt32LE(entry + 20), size: directory.readUInt32LE(entry + 24) });
        }
        entry = next;
      }
      return entries;
    }
    throw new Error("Invalid ZIP directory.");
  } finally {
    closeSync(fd);
  }
}

function archive(path: string) {
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return;
    const stamp = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
    const cached = archives.get(path);
    if (cached?.stamp === stamp) return cached;
    const next: { stamp: string; entries?: Map<string, ZipEntry>; client?: boolean } = { stamp };
    try {
      next.entries = readZipIndex(path, stat.size);
      next.client = [...next.entries.keys()].some((name) => name.startsWith("assets/minecraft/textures/") && name.endsWith(".png"));
    } catch {
      // Invalid archives are cached until the file changes.
    }
    archives.set(path, next);
    return next;
  } catch {
    archives.delete(path);
  }
}

function zipReader(fd: number, entries: Map<string, ZipEntry>): AssetSource {
  return (name) => {
    const entry = entries.get(name);
    if (!entry || entry.packed > maxAssetSize || entry.size > maxAssetSize) return;
    try {
      const header = readBytes(fd, entry.offset, 30);
      if (header.readUInt32LE(0) !== 0x04034b50) return;
      const data = readBytes(fd, entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), entry.packed);
      const bytes = entry.method === 0 ? data : inflateRawSync(data, { maxOutputLength: maxAssetSize });
      if (bytes.length === entry.size) return bytes;
    } catch {
      // The entry cannot be read.
    }
  };
}

export function readArchive(path: string, visit: (names: Iterable<string>, read: AssetSource) => void) {
  const entries = archive(path)?.entries;
  if (!entries) return;
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return;
  }
  try {
    visit(entries.keys(), zipReader(fd, entries));
  } finally {
    closeSync(fd);
  }
}

function zipSource(path: string): AssetSource {
  const entries = archive(path)?.entries;
  return (name) => {
    if (!entries?.has(name)) return;
    try {
      const fd = openSync(path, "r");
      try {
        return zipReader(fd, entries)(name);
      } finally {
        closeSync(fd);
      }
    } catch {
      // The archive cannot be opened.
    }
  };
}

function children(path: string) {
  try {
    return readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

function json(bytes?: Buffer) {
  try {
    return bytes ? object(JSON.parse(bytes.toString("utf8"))) : {};
  } catch {
    return {};
  }
}

export function validateMinecraftJar(path: string): string | undefined {
  if (!/\.jar$/i.test(path)) return "Select a file with the .jar extension.";
  const zip = archive(path);
  if (!zip) return "The client JAR file does not exist or cannot be read.";
  if (!zip.entries) return "The client JAR is not a readable ZIP archive.";
  if (!zip.client) return "The JAR has no Minecraft textures in assets/minecraft/textures/.";
}

export function detectMinecraftJars(prismRoot: string | null) {
  const found = new Map<string, DetectedMinecraftJar>();
  function scan(root: string, source: "prism" | "minecraft") {
    for (const { name: version } of children(root)) {
      const path = resolve(root, version, source === "prism" ? `minecraft-${version}-client.jar` : `${version}.jar`);
      if (found.has(path) || !archive(path)) continue;
      found.set(path, { path, version, source, valid: !validateMinecraftJar(path) });
    }
  }
  for (const root of [prismRoot, join(homedir(), ".local/share/PrismLauncher"),
    join(homedir(), ".var/app/org.prismlauncher.PrismLauncher/data/PrismLauncher")]) {
    if (root) scan(join(root, "libraries/com/mojang/minecraft"), "prism");
  }
  scan(join(homedir(), ".minecraft/versions"), "minecraft");
  return [...found.values()].sort((a, b) => Number(b.version === "1.21.1") - Number(a.version === "1.21.1") ||
    b.version.localeCompare(a.version, undefined, { numeric: true }));
}

export function assetSetupStatus({ minecraftJarPath, prismRoot }: WorkspaceConfig): AssetSetupStatus {
  const detectedJars = detectMinecraftJars(prismRoot);
  const error = minecraftJarPath ? validateMinecraftJar(minecraftJarPath) : undefined;
  const valid = !!minecraftJarPath && !error;
  let version = detectedJars.find(({ path }) => path === minecraftJarPath)?.version ?? null;
  if (valid && minecraftJarPath && !version) {
    const metadata = json(zipSource(minecraftJarPath)("version.json"));
    version = string(metadata.id) ?? basename(minecraftJarPath, ".jar");
    detectedJars.push({ path: minecraftJarPath, version, source: "custom", valid });
  }
  return { configured: !!minecraftJarPath, valid, minecraftJarPath, version, error, detectedJars };
}

type ResourceLayer = { path: string; archive?: boolean; assets?: boolean; data?: boolean };

let archiveWorkspace: string;

export function workspaceResourceLayers({ packPath, instancePath, minecraftJarPath }: WorkspaceConfig) {
  const key = JSON.stringify([packPath, instancePath, minecraftJarPath]);
  if (key !== archiveWorkspace) {
    archives.clear();
    archiveWorkspace = key;
  }

  const layers: ResourceLayer[] = [];
  function directory(path: string, assets: boolean, data: boolean) {
    layers.push({ path, assets, data });
  }
  function packs(root: string, assets: boolean, data: boolean) {
    for (const entry of children(root)) {
      const path = join(root, entry.name);
      if (entry.isDirectory()) directory(path, assets, data);
      else if (/\.(zip|jar)$/i.test(entry.name)) layers.push({ path, archive: true, assets, data });
      else if (entry.isSymbolicLink()) directory(path, assets, data);
    }
  }

  if (packPath) {
    const client = join(packPath, ".pakku/client-overrides");
    const common = join(packPath, ".pakku/overrides");
    const overrides = join(packPath, "overrides");

    directory(join(client, "kubejs"), true, false);
    packs(join(client, "resourcepacks"), true, false);
    directory(join(common, "kubejs"), true, true);
    packs(join(common, "config/openloader/packs"), true, true);
    directory(join(overrides, "kubejs"), true, true);
    directory(join(packPath, "kubejs"), true, true);

    // Keep support for loose resources and packs in the legacy layout.
    directory(overrides, true, true);
    directory(join(overrides, "resourcepacks"), true, false);
    packs(join(overrides, "resourcepacks"), true, false);
    packs(join(overrides, "datapacks"), false, true);
    directory(packPath, true, true);
    packs(join(packPath, "datapacks"), false, true);
  }
  if (instancePath) {
    directory(join(instancePath, "kubejs"), true, true);
    packs(join(instancePath, "resourcepacks"), true, false);
    packs(join(instancePath, "config/openloader/packs"), true, true);
    directory(instancePath, true, true);
    directory(join(instancePath, "resourcepacks"), true, false);
    packs(join(instancePath, "datapacks"), false, true);
  }
  return layers;
}

function directorySource(workspace: WorkspaceConfig, directory: string): AssetSource {
  const root = [workspace.packPath, workspace.instancePath].find((path) => {
    if (!path) return false;
    const suffix = relative(path, directory);
    return !isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(".." + sep);
  });
  const prefix = root && relative(root, directory).split(sep).filter(Boolean);
  return (name) => {
    try {
      if (!root || !prefix) return;
      let path = root;
      if (!lstatSync(path).isDirectory()) return;
      for (const part of [...prefix, ...name.split("/")]) {
        if (!part || part === "." || part === ".." || /[\\:]/.test(part)) return;
        path = join(path, part);
        const stat = lstatSync(path);
        if (stat.isSymbolicLink() || !(stat.isDirectory() || stat.isFile())) return;
      }
      const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > 16 * 1024 * 1024) return;
        return readBytes(fd, 0, stat.size);
      } finally {
        closeSync(fd);
      }
    } catch {
      return undefined;
    }
  };
}

function* assetSources(workspace: WorkspaceConfig) {
  const { instancePath, minecraftJarPath } = workspace;
  for (const layer of workspaceResourceLayers(workspace)) {
    if (layer.assets) yield layer.archive ? zipSource(layer.path) : directorySource(workspace, layer.path);
  }
  if (instancePath) {
    const mods = join(instancePath, "mods");
    for (const { name } of children(mods)) {
      if (/\.jar$/i.test(name)) yield zipSource(join(mods, name));
    }
  }
  if (minecraftJarPath) yield zipSource(minecraftJarPath);
}

function assetId(id: string, defaultNamespace = "minecraft") {
  const parts = id.includes(":") ? id.split(":") : [defaultNamespace, id];
  const [namespace, name] = parts;
  if (parts.length !== 2 || !/^[a-z0-9_.-]+$/.test(namespace ?? "") || namespace === "." || namespace === ".." ||
      !name || !name.split("/").every((part) => /^[a-z0-9_.-]+$/.test(part) && part !== "." && part !== "..")) return;
  return { namespace, name };
}

function texturePath(id: string, defaultNamespace?: string) {
  const asset = assetId(id, defaultNamespace);
  if (asset) return `assets/${asset.namespace}/textures/${asset.name.replace(/\.png$/, "")}.png`;
}

const fonts = new Map<boolean, { ascii: Buffer; runes?: Buffer; font: ReturnType<typeof buildMinecraftFont> }>();

export function resolveMinecraftFont(workspace: WorkspaceConfig, alternate: boolean) {
  if (!workspace.minecraftJarPath) return;
  const ascii = resolveTexture(workspace, "minecraft:font/ascii");
  const runes = alternate ? resolveTexture(workspace, "minecraft:font/ascii_sga") : undefined;
  if (!ascii || (alternate && !runes)) return;
  const cached = fonts.get(alternate);
  if (cached?.ascii.equals(ascii) && (!runes || cached.runes?.equals(runes))) return cached.font;
  // The SGA sheet has letters only. Use regular digits and punctuation for the other cells.
  let font: ReturnType<typeof buildMinecraftFont>;
  try {
    font = runes ? buildMinecraftFont(runes, ascii) : buildMinecraftFont(ascii);
  } catch (error) {
    const read = zipSource(workspace.minecraftJarPath);
    const vanilla = read("assets/minecraft/textures/font/ascii.png");
    if (!vanilla) throw error;
    const sga = alternate && read("assets/minecraft/textures/font/ascii_sga.png");
    font = sga ? buildMinecraftFont(sga, vanilla) : buildMinecraftFont(vanilla);
  }
  fonts.set(alternate, { ascii, runes, font });
  return font;
}

export function resolveTexture(workspace: WorkspaceConfig, id: string) {
  const path = texturePath(id);
  if (!path) return;
  for (const read of assetSources(workspace)) {
    const bytes = read(path);
    if (bytes) return bytes;
  }
}

export function resolveIcon(workspace: WorkspaceConfig, id: string) {
  const item = assetId(id);
  if (!item) return;
  const sources = [...assetSources(workspace)];
  function lookup(path: string) {
    for (const read of sources) {
      const bytes = read(path);
      if (bytes) return bytes;
    }
  }
  for (const read of sources) {
    for (const name of [`item/${item.name}`, `block/${item.name}`, ...["_front", "_side", "_top"].map((suffix) => `block/${item.name}${suffix}`)]) {
      const bytes = read(texturePath(name, item.namespace)!);
      if (bytes) return bytes;
    }
    let model = assetId(`item/${item.name}`, item.namespace);
    const textures: Record<string, unknown> = {};
    for (let depth = 0; model && depth <= 2; depth++) {
      const path = `assets/${model.namespace}/models/${model.name}.json`;
      const data = json(depth === 0 ? read(path) : lookup(path));
      for (const [key, value] of Object.entries(object(data.textures))) {
        if (!Object.hasOwn(textures, key)) {
          const ref = string(value);
          if (ref) textures[key] = ref.includes(":") || ref.startsWith("#") ? ref : `minecraft:${ref}`;
        }
      }
      const parent = string(data.parent);
      model = parent ? assetId(parent) : undefined;
    }
    for (const key of ["layer0", "all", "front", "side", "top"]) {
      let ref = string(textures[key]);
      const seen = new Set<string>();
      while (ref?.startsWith("#") && !seen.has(ref)) {
        seen.add(ref);
        ref = string(textures[ref.slice(1)]);
      }
      const path = ref && texturePath(ref);
      const bytes = path ? lookup(path) : undefined;
      if (bytes) return bytes;
    }
  }
}

const modelFaces = ["down", "up", "north", "south", "west", "east"] as const;

function matchesModelCondition(condition: unknown, state: Record<string, string>): boolean {
  return Object.entries(object(condition)).every(([key, value]) => {
    if (key === "OR" || key === "AND") {
      if (!Array.isArray(value)) return false;
      const matches = (entry: unknown) => matchesModelCondition(entry, state);
      return key === "OR" ? value.some(matches) : value.every(matches);
    }
    if (!Object.hasOwn(state, key)) return false;
    const values = String(value);
    return values.startsWith("!")
      ? !values.slice(1).split("|").includes(state[key])
      : values.split("|").includes(state[key]);
  });
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function coordinates(value: unknown): BlockModelElement["from"] | undefined {
  if (Array.isArray(value) && value.length === 3 && value.every(finite)) {
    return [value[0], value[1], value[2]];
  }
}

function modelTexture(value: unknown, textures: Map<string, string>) {
  let ref = string(value);
  const seen = new Set<string>();
  while (ref?.startsWith("#") && !seen.has(ref)) {
    seen.add(ref);
    ref = textures.get(ref.slice(1));
  }
  const asset = ref && assetId(ref);
  return asset ? `${asset.namespace}:${asset.name}` : "minecraft:missingno";
}

function modelElement(value: unknown, textures: Map<string, string>): BlockModelElement | undefined {
  const data = object(value);
  const from = coordinates(data.from);
  const to = coordinates(data.to);
  if (!from || !to) return;
  const element: BlockModelElement = { from, to, faces: {} };
  const rotation = object(data.rotation);
  const origin = coordinates(rotation.origin);
  const { axis, angle } = rotation;
  if (origin && (axis === "x" || axis === "y" || axis === "z") && finite(angle)) {
    element.rotation = { origin, axis, angle, rescale: rotation.rescale === true };
  }
  if (data.shade === false) element.shade = false;
  const faces = object(data.faces);
  for (const direction of modelFaces) {
    if (!Object.hasOwn(faces, direction)) continue;
    const { texture, uv, rotation, tintindex } = object(faces[direction]);
    const face: BlockModelFace = { texture: modelTexture(texture, textures) };
    if (Array.isArray(uv) && uv.length === 4 && uv.every(finite)) face.uv = [uv[0], uv[1], uv[2], uv[3]];
    if (rotation === 90 || rotation === 180 || rotation === 270) face.rotation = rotation;
    if (finite(tintindex)) face.tintindex = tintindex;
    element.faces[direction] = face;
  }
  if (Object.keys(element.faces).length) return element;
}

export function resolveBlockModel(workspace: WorkspaceConfig, blockId: string, state: Record<string, string>): ResolvedBlockModel | undefined {
  const block = assetId(blockId);
  if (!block) return;
  const sources = [...assetSources(workspace)];
  function lookup(path: string) {
    for (const read of sources) {
      const bytes = read(path);
      if (bytes) return json(bytes);
    }
    return {};
  }

  const blockstate = lookup(`assets/${block.namespace}/blockstates/${block.name}.json`);
  const variants = object(blockstate.variants);
  let variant = variants[""];
  let specificity = 0;
  for (const [key, apply] of Object.entries(variants)) {
    if (!key) continue;
    const pairs = key.split(",").map((pair) => pair.split("="));
    if (pairs.length > specificity && pairs.every(([name, value]) => Object.hasOwn(state, name) && state[name] === value)) {
      variant = apply;
      specificity = pairs.length;
    }
  }

  const models = [variant];
  if (Array.isArray(blockstate.multipart)) {
    for (const entry of blockstate.multipart) {
      const { when, apply } = object(entry);
      if (when === undefined || matchesModelCondition(when, state)) models.push(apply);
    }
  }

  const parts: ResolvedBlockModel["parts"] = [];
  for (const choice of models) {
    const { model, x, y, uvlock } = object(Array.isArray(choice) ? choice[0] : choice);
    const textures = new Map<string, string>();
    const seen = new Set<string>();
    let elements: unknown[] | undefined;
    let ref = string(model);
    for (let depth = 0; ref && depth < 12; depth++) {
      const asset = assetId(ref);
      if (!asset) break;
      const path = `assets/${asset.namespace}/models/${asset.name}.json`;
      if (seen.has(path)) break;
      seen.add(path);
      const data = lookup(path);
      for (const [key, value] of Object.entries(object(data.textures))) {
        const texture = string(value);
        if (texture && !textures.has(key)) textures.set(key, texture);
      }
      if (!elements && Array.isArray(data.elements)) elements = data.elements;
      if (data.parent === "builtin/entity" || data.parent === "minecraft:builtin/entity") break;
      ref = string(data.parent);
    }
    const resolved = (elements ?? []).flatMap((element) => modelElement(element, textures) ?? []);
    if (resolved.length) parts.push({ x: finite(x) ? x : 0, y: finite(y) ? y : 0, uvlock: uvlock === true, elements: resolved });
  }
  if (parts.length) return { parts };
}
