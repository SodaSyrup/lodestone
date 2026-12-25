import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export { stateDir as dataDir } from "./runtime-paths";

export function workspaceDataPath(root: string, name: string) {
  return resolve(root, ".lodestone", name);
}

// Keep machine-specific files out of the pack repository. Notes and run configurations can be shared.
const ignoredFiles = ["workspace.json", "registry.sqlite*", "bridge.json", "sync-manifest.json", "backups/", "icon-cache/"];

export function prepareWorkspaceData(root: string) {
  const path = workspaceDataPath(root, ".gitignore");
  if (existsSync(path)) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, ignoredFiles.join("\n") + "\n", { flag: "wx" });
}

export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function string(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
