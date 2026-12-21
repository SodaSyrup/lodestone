import { closeSync, constants, copyFileSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { KubeJsLogError, KubeJsScriptBucket, KubeJsSummary, WorkspaceConfig } from "@lodestone/protocol";
import { isWorkspaceDirectory, workspaceFiles } from "./files";
import { classifyReloadScope } from "./reload-scope";

const buckets = ["startup_scripts", "server_scripts", "client_scripts"] as const;
const packFolders = [".pakku/overrides/kubejs", "overrides/kubejs", "kubejs"];
const scriptExtension = /\.[jt]s$/i;
const errorLimit = 50;
const logBlockSize = 64 * 1024;

const templates = {
  recipes: { buckets: ["server_scripts"], content: "ServerEvents.recipes(event => {\n  // Add or remove recipes here.\n})\n" },
  tags: { buckets: ["server_scripts"], content: "ServerEvents.tags('item', event => {\n  // Add or remove item tags here.\n})\n" },
  custom_item: { buckets: ["startup_scripts"], content: "StartupEvents.registry('item', event => {\n  // Register items here.\n})\n" },
  custom_block: { buckets: ["startup_scripts"], content: "StartupEvents.registry('block', event => {\n  // Register blocks here.\n})\n" },
  tooltips: { buckets: ["client_scripts", "server_scripts"], content: "ItemEvents.modifyTooltips(event => {\n  // Add or change item tooltips here.\n})\n" },
  blank: { buckets, content: "// KubeJS script for Minecraft 1.21.1\n" },
};

type RootKind = KubeJsSummary["rootKind"];
type Location = { workspacePath: string; folder: string; kind: RootKind };

function detectRoot(workspace: WorkspaceConfig): Location | undefined {
  for (const kind of ["pack", "instance"] as const) {
    const path = kind === "pack" ? workspace.packPath : workspace.instancePath;
    if (!path) continue;
    if (!lstatSync(path, { throwIfNoEntry: false })) continue;
    const workspacePath = realpathSync(path);
    for (const folder of kind === "pack" ? packFolders : ["kubejs"]) {
      if (isWorkspaceDirectory(workspacePath, folder)) return { workspacePath, folder, kind };
    }
  }
}

function ensureDirectories(root: string, folder: string) {
  let directory = root;
  for (const part of folder.split("/")) {
    directory = join(directory, part);
    if (!lstatSync(directory, { throwIfNoEntry: false })) mkdirSync(directory);
    if (!lstatSync(directory).isDirectory()) throw new Error("Use regular folders for KubeJS scripts.");
  }
}

function scriptScope(bucket: KubeJsScriptBucket) {
  return classifyReloadScope(`kubejs/${bucket}`)!;
}

export function kubeJsScriptFile(workspace: WorkspaceConfig, path: unknown, rootKind: unknown) {
  const root = detectRoot(workspace);
  if (!root || root.kind !== rootKind || typeof path !== "string" || !path.startsWith(`${root.folder}/`)) {
    throw new Error("Open a script from the current KubeJS folder.");
  }
  const relativePath = path.slice(root.folder.length + 1);
  const bucket = buckets.find((value) => relativePath.startsWith(`${value}/`));
  if (!bucket || !scriptExtension.test(relativePath)) throw new Error("Open a KubeJS script file.");
  return { ...root, reloadScope: scriptScope(bucket), instanceRelativePath: `kubejs/${relativePath}` };
}

export function syncKubeJsScript(instancePath: string, file: ReturnType<typeof kubeJsScriptFile>, path: string) {
  const instance = realpathSync(instancePath);
  if (instance === file.workspacePath && path === file.instanceRelativePath) return;
  const target = join(instance, file.instanceRelativePath);
  ensureDirectories(instance, file.instanceRelativePath.slice(0, file.instanceRelativePath.lastIndexOf("/")));
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.nlink > 1)) throw new Error("The KubeJS script conflicts with an instance file.");
  copyFileSync(join(file.workspacePath, path), target);
}

export function createKubeJsScript(workspace: WorkspaceConfig, { bucket, name, template }: Record<string, unknown>) {
  const scriptBucket = buckets.find((value) => value === bucket);
  if (!scriptBucket) throw new Error("Select a KubeJS script folder.");
  if (typeof name !== "string") throw new Error("Enter a script filename.");
  const cleanName = name.trim().replace(/\.js$/i, "");
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,119}$/.test(cleanName) || cleanName.includes("..") || cleanName.endsWith(".") ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(cleanName)) {
    throw new Error("Use a filename with letters, numbers, underscores, hyphens, or periods.");
  }
  if (typeof template !== "string" || !Object.hasOwn(templates, template)) throw new Error("Select a script template.");
  const starter = templates[template as keyof typeof templates];
  if (!(starter.buckets as readonly string[]).includes(scriptBucket)) throw new Error("Select a template for this script folder.");
  const kind = workspace.packPath ? "pack" : "instance";
  const workspacePath = workspace.packPath ?? workspace.instancePath;
  if (!workspacePath) throw new Error("Set a pack or instance folder first.");
  const root = detectRoot(workspace) ?? { workspacePath: realpathSync(workspacePath), folder: "kubejs", kind };
  const directory = `${root.folder}/${scriptBucket}`;
  ensureDirectories(root.workspacePath, directory);
  const relativePath = `${directory}/${cleanName}.js`;
  const path = join(root.workspacePath, relativePath);
  writeFileSync(path, starter.content, { flag: "wx" });
  return { path, relativePath, root: root.kind };
}

function* readLog(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const { size, mtimeMs } = fstatSync(fd);
    let remainder = Buffer.alloc(0);
    for (let end = size; end > 0;) {
      const start = Math.max(0, end - logBlockSize);
      const block = Buffer.alloc(end - start);
      const length = readSync(fd, block, 0, block.length, start);
      const buffer = Buffer.concat([block.subarray(0, length), remainder]);
      let lineEnd = buffer.length;
      for (let index = buffer.lastIndexOf(10); index >= 0; index = index ? buffer.lastIndexOf(10, index - 1) : -1) {
        yield { row: buffer.toString("utf8", index + 1, lineEnd), mtimeMs };
        lineEnd = index;
      }
      remainder = buffer.subarray(0, lineEnd);
      end = start;
    }
    if (remainder.length) yield { row: remainder.toString("utf8"), mtimeMs };
  } finally {
    closeSync(fd);
  }
}

function logErrors(instancePath: string | null): KubeJsLogError[] {
  if (!instancePath || !isWorkspaceDirectory(instancePath, "logs/kubejs")) return [];
  const matches: { error: KubeJsLogError; time: number }[] = [];
  for (const bucket of buckets) {
    const path = join(instancePath, "logs/kubejs", bucket.replace("_scripts", ".log"));
    let count = 0;
    for (const { row, mtimeMs } of readLog(path)) {
      const match = /\[ERROR\]\s*(.*)|\b(?:[\w.]*Error):\s*(.*)/i.exec(row);
      if (!match) continue;
      const message = (match[1] ?? match[2]).trim();
      const location = /([\w./\\-]+\.[jt]s)(?:(?::|#)(\d+)|\s+line\s+(\d+))?/i.exec(row);
      const date = new Date(mtimeMs);
      const clock = /\b(\d{2}):(\d{2}):(\d{2})(?:[.,](\d{3}))?\b/.exec(row.slice(0, match.index));
      const time = clock
        ? new Date(date).setHours(Number(clock[1]), Number(clock[2]), Number(clock[3]), Number(clock[4] ?? 0))
        : mtimeMs;
      matches.push({ time, error: {
        bucket, message, file: location?.[1], line: Number(location?.[2] ?? location?.[3]) || undefined,
      } });
      if (++count === errorLimit) break;
    }
  }
  return matches.sort((a, b) => b.time - a.time).slice(0, errorLimit).map(({ error }) => error);
}

export function kubeJsSummary(workspace: WorkspaceConfig): KubeJsSummary {
  const root = detectRoot(workspace);
  const scripts: KubeJsSummary["scripts"] = [];
  if (root) {
    for (const bucket of buckets) {
      const folder = `${root.folder}/${bucket}`;
      if (!isWorkspaceDirectory(root.workspacePath, folder)) continue;
      const paths = [...workspaceFiles(root.workspacePath, folder)].filter((path) => scriptExtension.test(path)).sort();
      for (const relativePath of paths) {
        const path = join(root.workspacePath, relativePath);
        const stat = lstatSync(path, { throwIfNoEntry: false });
        if (stat?.isFile()) scripts.push({
          path, relativePath, name: basename(path), bucket, reloadScope: scriptScope(bucket), root: root.kind, sizeBytes: stat.size,
        });
      }
    }
  }
  return { detected: !!root, rootPath: root ? join(root.workspacePath, root.folder) : null,
    rootKind: root?.kind ?? (workspace.packPath ? "pack" : "instance"), scripts, errors: logErrors(workspace.instancePath) };
}
