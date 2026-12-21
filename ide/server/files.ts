import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { WorkspaceConfig } from "@lodestone/protocol";
import { classifyReloadScope } from "./reload-scope";

const maxFileSize = 2 * 1024 * 1024;
const ignoredFolders = new Set([".git", "node_modules", ".lodestone"]);

export function isIgnored(path: string) {
  return path.split(/[\\/]/).some((part) => ignoredFolders.has(part.toLowerCase()));
}

export function workspaceRoot(workspace: WorkspaceConfig) {
  return workspace.packPath ?? workspace.instancePath;
}

export function isWorkspaceDirectory(root: string, folder: string) {
  let directory = root;
  for (const component of folder.split("/").filter(Boolean)) {
    directory = join(directory, component);
    if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return false;
  }
  return true;
}

export function* workspaceFiles(root: string, folder: string): Generator<string> {
  const directory = join(root, folder);
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    if (isIgnored(path) || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) yield* workspaceFiles(root, path);
    else if (entry.isFile()) yield path;
  }
}

export function filePath(workspace: WorkspaceConfig, path: unknown) {
  if (typeof path !== "string" || !path || isAbsolute(path) || /[\\:\x00-\x1f]/.test(path) ||
      path.split("/").some((part) => !part || part === "." || part === "..") || isIgnored(path)) {
    throw new Error("Enter a relative path inside the workspace.");
  }
  const root = workspaceRoot(workspace);
  if (!root) throw new Error("Set a workspace path first.");
  const resolvedRoot = realpathSync(root);
  let target = resolvedRoot;
  for (const part of path.split("/")) {
    target = join(target, part);
    if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error("Symbolic links cannot be opened in the workspace editor.");
    }
  }
  return { target, root: resolvedRoot };
}

function readText(target: string) {
  const stats = lstatSync(target);
  if (!stats.isFile() || stats.size > maxFileSize) throw new Error("Open a regular text file under 2 MiB.");
  const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(target));
  if (content.includes("\0")) throw new Error("Open a text file.");
  return { content, mode: stats.mode & 0o777 };
}

export function fileReloadScope(workspace: WorkspaceConfig, path: unknown) {
  if (typeof path !== "string" || (separatePack(workspace) && instanceRelativePath(path) === path)) return;
  const scope = classifyReloadScope(instanceRelativePath(path));
  if (scope === "CLIENT_ASSETS" || scope === "SERVER_DATA") return scope;
}

export function separatePack({ packPath, instancePath }: WorkspaceConfig) {
  return !!(packPath && instancePath && packPath !== instancePath);
}

export function readWorkspaceFile(workspace: WorkspaceConfig, path: unknown) {
  const { target, root } = filePath(workspace, path);
  return { path, root, content: readText(target).content, reloadScope: fileReloadScope(workspace, path) };
}

export function writeWorkspaceFile(workspace: WorkspaceConfig, path: unknown, content: unknown, original: unknown, expectedRoot: unknown) {
  const { target, root } = filePath(workspace, path);
  if (expectedRoot !== undefined && expectedRoot !== root) throw new Error("Open the file again in the current workspace.");
  if (typeof content !== "string" || content.includes("\0") || Buffer.byteLength(content) > maxFileSize) {
    throw new Error("Save a text file under 2 MiB.");
  }
  const current = readText(target);
  if (original !== undefined && original !== current.content) {
    throw new Error("The file changed on disk. Close and reopen it before saving.");
  }
  if (content === current.content) return;
  const temporary = join(dirname(target), `.lodestone-${crypto.randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, content, { flag: "wx", mode: current.mode });
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export const overrideFolders = [
  [".pakku/overrides", "common"], [".pakku/client-overrides", "client"], [".pakku/server-overrides", "server"],
  ["overrides", "common"], ["client-overrides", "client"], ["server-overrides", "server"],
] as const;
export const overridePrefixes = overrideFolders.map(([folder]) => folder + "/");

export function serverOnly(path: string) {
  return /^(?:\.pakku\/)?server-overrides\//.test(path.replaceAll("\\", "/"));
}

export function overrideRelativePath(path: string) {
  const prefix = overridePrefixes.find((prefix) => path.startsWith(prefix));
  return prefix ? path.slice(prefix.length) : path;
}

export function instanceRelativePath(path: string) {
  return serverOnly(path) ? path : overrideRelativePath(path);
}

export function mirrorPackFileToInstance(workspace: WorkspaceConfig, path: string, destination?: string) {
  if (serverOnly(path) || !separatePack(workspace)) return;
  const relativePath = destination ?? instanceRelativePath(path);
  if (!destination && relativePath === path) return;

  const source = filePath(workspace, path);
  const target = filePath({ ...workspace, packPath: null }, relativePath);
  if (source.target === target.target) return;
  const sourceStats = lstatSync(source.target);
  const targetStats = lstatSync(target.target, { throwIfNoEntry: false });
  if (!sourceStats.isFile() || sourceStats.nlink !== 1 ||
      (targetStats && (!targetStats.isFile() || targetStats.nlink !== 1))) {
    throw new Error("Sync requires regular files without links.");
  }

  mkdirSync(dirname(target.target), { recursive: true });
  const temporary = join(dirname(target.target), `.lodestone-${crypto.randomUUID()}.tmp`);
  try {
    copyFileSync(source.target, temporary, constants.COPYFILE_EXCL);
    renameSync(temporary, target.target);
  } finally {
    rmSync(temporary, { force: true });
  }
}
