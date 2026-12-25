import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { isAbsolute, dirname, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import JSON5 from "json5";
import type { PakkuSyncResult, SyncConflict, WorkspaceConfig } from "@lodestone/protocol";
import { instanceRelativePath, separatePack } from "./files";
import { dataDir, object, readJson, string, writeJson } from "./local-json";
import { jarMods } from "./overlay";

type Roots = Pick<WorkspaceConfig, "packPath" | "instancePath">;
type RecordInfo = { foreign?: boolean; lockHash?: string; kind: "override" | "mod"; source?: string; project?: string; sha256: string; size: number; mtimeMs: number };
type Wanted = Pick<RecordInfo, "kind" | "source" | "project"> & { file?: ReturnType<typeof downloadableFile> };
const folders = ["overrides", ".pakku/overrides", "client-overrides", ".pakku/client-overrides"];
const manifest = ".lodestone/sync-manifest.json";
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const hashes = new Map<string, { stamp: string; value: string }>();
function sha(path: string, algorithm = "sha256") {
  const { ino, size, mtimeNs, ctimeNs } = lstatSync(path, { bigint: true });
  const key = algorithm + ":" + path, stamp = [ino, size, mtimeNs, ctimeNs].join(":");
  const known = hashes.get(key);
  if (known?.stamp === stamp) return known.value;
  const value = createHash(algorithm).update(readFileSync(path)).digest("hex");
  if (hashes.size >= 20000) hashes.clear();
  hashes.set(key, { stamp, value });
  return value;
}
let queue = Promise.resolve();
function serialized<T>(task: () => Promise<T>) {
  const result = queue.then(task);
  queue = result.then(() => {}, () => {});
  return result;
}

function valid(path: string) {
  return typeof path === "string" && !/[\\:\x00-\x1f\x7f]/.test(path) &&
    path.split("/").every(part => part && !/^(\.|\.\.|\.git|\.lodestone)$/i.test(part) && !/[. ]$/.test(part));
}

function checked(root: string, path: string, internal = false) {
  if (!internal && !valid(path)) throw new Error("Invalid sync path.");
  let target = root;
  for (const part of path.split("/")) {
    target = join(target, part);
    const info = stat(target);
    if (info && !info.isDirectory() && !info.isFile()) throw new Error("Sync cannot write through a link: " + path);
  }
  return target;
}

function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return !path || (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep));
}

function roots({ packPath, instancePath }: Roots) {
  if (!packPath || !instancePath) throw new Error("Set both workspace paths first.");
  if (!statSync(packPath).isDirectory() || !statSync(instancePath).isDirectory()) {
    throw new Error("Select a pack folder and an instance folder.");
  }
  const pack = realpathSync(packPath), target = realpathSync(instancePath);
  const sources = folders.map(dir => join(pack, dir)).filter(stat);
  if (pack === target || sources.some(source => contains(source, target) || contains(target, source))) {
    throw new Error("Use separate pack and instance folders outside the overrides folder.");
  }
  const file = checked(target, manifest, true);
  let records = new Map<string, RecordInfo>();

  try {
    const data = object(readJson(file));
    if (data.version === 1 && typeof data.packPath === "string") {
      const entries = Object.entries(object(data.files)) as [string, RecordInfo][];
      if (entries.every(([path, r]) => valid(path) && r && /^[a-f0-9]{64}$/.test(r.sha256) &&
          Number.isFinite(r.size) && Number.isFinite(r.mtimeMs) &&
          (r.kind === "mod" ? typeof r.project === "string" && /^(mods|resourcepacks|shaderpacks)\/[^/]+$/.test(path)
            : r.kind === "override" && r.source && valid(r.source) && instanceRelativePath(r.source) === path))) {
        records = new Map(entries);
        if (data.packPath !== pack) for (const record of records.values()) record.foreign = true;
      }
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  function save() {
    writeJson(checked(target, manifest, true), { version: 1, packPath: pack, files: Object.fromEntries(records) });
  }
  return { pack, target, records, save };
}

function info(path: string, wanted: Wanted, old?: RecordInfo): RecordInfo {
  const { size, mtimeMs } = lstatSync(path);
  const sha256 = old && old.size === size && old.mtimeMs === mtimeMs ? old.sha256 : sha(path);
  return { lockHash: wanted.file?.hash?.value, kind: wanted.kind, project: wanted.project, source: wanted.source, sha256, size, mtimeMs };
}

function equivalent(a: string, b: string) {
  const parse = a.endsWith(".toml") ? Bun.TOML.parse : /\.json5?$/.test(a) ? JSON5.parse : undefined;
  if (!parse) return false;
  try { return isDeepStrictEqual(parse(readFileSync(a, "utf8")), parse(readFileSync(b, "utf8"))); }
  catch { return false; }
}

function copy(from: string, to: string) {
  mkdirSync(dirname(to), { recursive: true });
  const temp = to + "." + crypto.randomUUID() + ".tmp";
  try {
    copyFileSync(from, temp, 1);
    renameSync(temp, to);
  } finally { rmSync(temp, { force: true }); }
}

function backup(root: string, path: string) {
  const to = checked(root, ".lodestone/backups/" + Date.now() + "-" + crypto.randomUUID() + "/" + path, true);
  mkdirSync(dirname(to), { recursive: true });
  renameSync(checked(root, path), to);
}

function downloadableFile(value: unknown) {
  const file = object(value);
  const name = string(file.file_name);
  const address = string(file.url);
  const url = address?.startsWith("https://") ? URL.parse(address) : null;
  if (!name || name === "." || name === ".." || /[<>:"/\\|?*\x00-\x1f]/.test(name) ||
      url && (url.protocol !== "https:" || url.username || url.password)) return;
  const hashes = object(file.hashes);
  const sha256 = string(hashes.sha256)?.toLowerCase();
  const sha512 = string(hashes.sha512)?.toLowerCase();
  const sha1 = string(hashes.sha1)?.toLowerCase();
  const hash = sha512 && /^[a-f0-9]{128}$/.test(sha512) ? { algorithm: "sha512", value: sha512 }
    : sha256 && /^[a-f0-9]{64}$/.test(sha256) ? { algorithm: "sha256", value: sha256 }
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
    const response = await fetch(file.url!, {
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

export async function planSync(workspace: Roots, mods = true) {
  const state = roots(workspace);
  const { pack, target, records } = state;
  const wanted = new Map<string, Wanted>();
  const conflicts: SyncConflict[] = [];
  const writes = new Map<string, string | undefined>();
  const removals = new Map<string, string>();
  const failed: PakkuSyncResult["failed"] = [];
  function scan(dir: string, prefix = "") {
    const folder = checked(pack, dir);
    if (!stat(folder)) return;
    for (const name of readdirSync(folder)) {
      if (/^(\.git|\.lodestone)$/i.test(name)) continue;
      const source = dir + "/" + name, path = prefix + name;
      const entry = lstatSync(join(pack, source));
      if (entry.isDirectory()) scan(source, path + "/");
      else if (entry.isFile()) wanted.set(path, { kind: "override", source });
    }
  }
  for (const dir of folders) scan(dir);
  // A direct editor save can also mirror a file outside an override folder.
  for (const [path, record] of records) {
    if (!record.foreign && record.kind === "override" && record.source === path &&
        !wanted.has(path) && stat(checked(pack, path))?.isFile()) {
      wanted.set(path, { kind: "override", source: path });
    }
  }
  let projects: unknown;
  if (mods) {
    try { projects = object(readJson(checked(pack, "pakku-lock.json"))).projects; }
    catch { projects = undefined; }
  }
  const present = (path: string) => stat(join(target, path));
  const disabled = new Set<string>();
  const lock = Array.isArray(projects) && projects.every(p => Array.isArray(object(p).files));
  if (mods && !lock && stat(join(pack, "pakku-lock.json"))) {
    failed.push({ name: "pakku-lock.json", reason: "The lockfile is not valid. Mods were not changed." });
  }
  if (lock) {
    for (const [path, r] of [...records]) {
      if (r.kind !== "mod") continue;
      if (path.endsWith(".disabled")) {
        if (present(path)) disabled.add(r.project!);
        else if (present(path.slice(0, -9))) {
          records.delete(path);
          records.set(path.slice(0, -9), r);
        }
      } else if (present(path + ".disabled")) {
        disabled.add(r.project!);
        if (!present(path)) {
          records.delete(path);
          records.set(path + ".disabled", r);
        }
      }
    }
    for (const p of (projects as unknown[]).map(object)) {
      if (string(p.side)?.toUpperCase() === "SERVER") continue;
      const files = (p.files as unknown[]).map(downloadableFile).filter(f => !!f);
      const file = files.find(f => f.type === "modrinth") ?? files[0];
      const project = string(p.pakku_id) ?? string(object(p.slug).modrinth) ?? string(p.slug);
      if (!file || !project) {
        failed.push({ name: project ?? "Pakku project", reason: "Missing project ID or file name." });
        continue;
      }
      const type = string(p.type)?.toUpperCase();
      let path = (type === "RESOURCEPACK" ? "resourcepacks/" : type === "SHADERPACK" ? "shaderpacks/" : "mods/") + file.name;
      if (disabled.has(project) || present(path + ".disabled")) path += ".disabled";
      if (wanted.has(path)) {
        failed.push({ name: path, reason: "Multiple pack files use this path." });
      } else wanted.set(path, { kind: "mod", project, file });
    }
  }
  for (const [path, item] of wanted) {
    if (present(path)?.isSymbolicLink()) {
      conflicts.push({ path, reason: "instance-changed", canCopy: false });
      continue;
    }
    const dest = checked(target, path);
    // A record from another pack folder does not prove that this pack owns the file.
    const old = records.get(path)?.foreign ? undefined : records.get(path);
    if (!stat(dest)) { writes.set(path, undefined); continue; }
    if (!stat(dest)?.isFile()) throw new Error("A folder blocks the file " + path);
    const current = info(dest, item, old);
    const source = item.source && checked(pack, item.source);
    const hash = item.file?.hash;
    const cachedMatch = old?.lockHash && old.lockHash === hash?.value && old.sha256 === current.sha256;
    const same = source ? sha(source) === current.sha256 || equivalent(source, dest)
      : cachedMatch || (hash && sha(dest, hash.algorithm) === hash.value);
    if (same) records.set(path, current);
    else if (current.sha256 === old?.sha256) writes.set(path, current.sha256);
    else {
      const unchanged = source ? sha(source) === old?.sha256 : hash && hash.value === old?.lockHash;
      conflicts.push({ path, reason: !old ? "untracked" : unchanged ? "instance-changed" : "both-changed", canCopy: !!source });
    }
  }
  for (const [path, old] of records) {
    if (wanted.has(path) || (old.kind === "mod" && !lock)) continue;
    if (present(path)?.isSymbolicLink()) continue;
    const dest = checked(target, path);
    if (!stat(dest)) records.delete(path);
    else if (!stat(dest)?.isFile()) throw new Error("A folder replaced the file " + path);
    else if (!old.foreign && info(dest, old, old).sha256 === old.sha256) removals.set(path, old.sha256);
    else conflicts.push({ path, reason: "removed-from-pack", canCopy: !old.foreign && !!old.source });
  }
  if (lock) conflicts.push(...await duplicates(target, wanted, records));
  return { ...state, conflicts, wanted, writes, removals, failed, lock };
}

async function duplicates(target: string, wanted: Map<string, Wanted>, records: Map<string, RecordInfo>) {
  const conflicts: SyncConflict[] = [];
  if (stat(checked(target, "mods"))) {
    const ids = new Set<string>();
    const extras = new Map<string, string[]>();
    for (const name of readdirSync(join(target, "mods"))) {
      if (!/\.jar(?:\.disabled)?$/i.test(name)) continue;
      const path = "mods/" + name;
      const jar = join(target, path);
      if (!stat(jar)?.isFile()) continue;
      const found = (await jarMods(jar, name).catch(() => [])).flatMap(m => m.modId && m.modId !== "lodestone_bridge" ? [m.modId] : []);
      if (wanted.has(path)) found.forEach(id => ids.add(id));
      else if (!records.has(path)) extras.set(path, found);
    }
    for (const [path, found] of extras) if (found.some(id => ids.has(id))) {
      conflicts.push({ path, reason: "duplicate-mod", canCopy: false });
    }
  }
  return conflicts;
}
type Output = (message: string, stream: "stdout" | "stderr") => void;
async function materialize(item: Wanted, pack: string, output: Output) {
  if (item.source) return { from: checked(pack, item.source), cached: false };
  const file = item.file!;
  const key = file.hash?.value ?? (file.url && createHash("sha256").update(file.url.href).digest("hex"));
  if (!key) throw new Error("Missing file URL and hash.");
  const cache = resolve(dataDir, "download-cache");
  mkdirSync(cache, { recursive: true });
  const from = checked(cache, key);
  if (await matchesFile(from, file.size, file.hash)) return { from, cached: true };
  if (!file.url) throw new Error("No HTTPS download URL.");
  output("Downloading " + file.name, "stdout");
  await downloadFile(file, from);
  return { from, cached: false };
}

export function applySync(workspace: Roots, mods = true, output: Output = () => {}) {
  return serialized(async () => {
    const plan = await planSync(workspace, mods);
    const { pack, target, records, wanted, failed, conflicts } = plan;
    const result: PakkuSyncResult = { installed: 0, cached: 0, overridesCopied: 0, removed: 0, failed, conflicts };
    const blocked = new Set(conflicts.map(c => wanted.get(c.path)?.project));
    const uncertain = failed.length > 0;
    const replaced = new Set([...wanted.values()].map(item => item.project));
    for (const failure of failed) output(failure.name + ": " + failure.reason, "stderr");
    try {
      const tasks = plan.writes.entries();
      async function install() {
        for (const [path, before] of tasks) {
          const item = wanted.get(path)!;
          try {
            const { from, cached } = await materialize(item, pack, output);
            const to = checked(target, path);
            if ((stat(to) ? sha(to) : undefined) !== before) throw new Error("File changed during sync.");
            copy(from, to);
            records.set(path, info(to, item));
            if (cached) result.cached++;
            if (item.file) result.installed++;
            else result.overridesCopied++;
          } catch (error) {
            blocked.add(item.project);
            const reason = error instanceof Error ? error.message : String(error);
            failed.push({ name: path, reason });
            output(path + ": " + reason, "stderr");
          }
        }
      }
      await Promise.all(Array.from({ length: 8 }, install));
      for (const [path, hash] of plan.removals) {
        const old = records.get(path)!;
        if (old.project && (blocked.has(old.project) || (uncertain && !replaced.has(old.project)))) continue;
        const to = checked(target, path);
        if (sha(to) !== hash) throw new Error("File changed during sync.");
        rmSync(to);
        records.delete(path);
        result.removed++;
      }
      if (plan.lock && (result.installed || result.overridesCopied)) {
        result.conflicts = conflicts.filter(c => c.reason !== "duplicate-mod")
          .concat(await duplicates(target, wanted, records));
      }
    } finally { plan.save(); }
    output(`Installed ${result.installed}, copied ${result.overridesCopied}, removed ${result.removed}, failed ${failed.length}.`, "stdout");
    return result;
  });
}

export function syncPakkuToInstance(packPath: string, instancePath: string, output: Output) {
  return applySync({ packPath, instancePath }, true, output);
}

export async function syncOverrides(workspace: Roots) {
  const { overridesCopied: copied, removed, conflicts, failed } = await applySync(workspace, false);
  if (failed.length) throw new Error(failed[0].reason);
  return { copied, removed, conflicts };
}

export function mirror(workspace: Roots, source: string, path: string) {
  return serialized(async () => {
    const { pack, target, records, save } = roots(workspace);
    const from = checked(pack, source), to = checked(target, path);
    if (!lstatSync(from).isFile()) throw new Error("Select a regular source file.");
    if (stat(to) && sha(to) !== sha(from) && (records.get(path)?.foreign || sha(to) !== records.get(path)?.sha256)) backup(target, path);
    copy(from, checked(target, path));
    records.set(path, info(to, { kind: "override", source }));
    save();
  });
}

export function overrideApplied(workspace: Roots, source: string, deleted: boolean) {
  const path = instanceRelativePath(source);
  if (path === source) return false;
  const { pack, target, records } = roots(workspace);
  const to = checked(target, path), from = checked(pack, source);
  if (deleted) return !stat(to);
  if (records.get(path)?.foreign) return false;
  return !!stat(to) && !!stat(from) && (sha(to) === sha(from) || equivalent(from, to));
}

export function resolveSync(workspace: Roots, paths: unknown, action: unknown) {
  return serialized(async () => {
    if (typeof action !== "string" || !Array.isArray(paths) || !["use-pack", "copy-to-pack"].includes(String(action))) throw new Error("Invalid resolution.");
    const { pack, target, conflicts, wanted, records, save } = await planSync(workspace);
    const selected = [...new Set(paths)].map(path => {
      const conflict = conflicts.find(c => c.path === path);
      if (!conflict || (action === "copy-to-pack" && !conflict.canCopy)) throw new Error("Refresh instance changes.");
      return conflict;
    });
    try {
      for (const { path, reason } of selected) {
        const item = wanted.get(path) ?? records.get(path);
        const to = checked(target, path);
        if (action === "copy-to-pack") {
          copy(to, checked(pack, item!.source!));
        } else {
          const remove = reason === "removed-from-pack" || reason === "duplicate-mod";
          const source = remove ? null : await materialize(item!, pack, () => {});
          backup(target, path);
          records.delete(path);
          if (!source) continue;
          copy(source.from, checked(target, path));
        }
        records.set(path, info(to, item!));
      }
    } finally { save(); }
    return { ok: true };
  });
}

export async function syncDiff(workspace: Roots, path: string) {
  const { pack, target, conflicts, wanted } = await planSync(workspace);
  if (!conflicts.some(c => c.path === path)) throw new Error("Refresh instance changes.");
  const source = wanted.get(path)?.source;
  if (!source) return path.endsWith(".jar") || path.endsWith(".disabled")
    ? "Cannot compare binary files." : "There is no pack text file to compare.";
  if (!Bun.which("git")) return "Install Git to compare files.";
  const proc = Bun.spawn(["git", "diff", "--no-index", "--no-ext-diff", "--", checked(pack, source), checked(target, path)], { stdout: "pipe" });
  const diff = await new Response(proc.stdout).text();
  if (await proc.exited > 1) throw new Error("Git could not compare these files.");
  const start = diff.indexOf("\n@@");
  if (start < 0) return /^Binary files/m.test(diff) ? "Cannot compare binary files." : "The files have the same content.";
  return path + "\n- pack\n+ instance" + diff.slice(start);
}

export async function syncStatus(workspace: WorkspaceConfig) {
  return separatePack(workspace) ? (await planSync(workspace)).conflicts : [];
}
