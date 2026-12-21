import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export const stateDir = resolve(Bun.env.LODESTONE_DATA_DIR ?? resolve(import.meta.dir, ".data"));
export const dataDir = Bun.env.LODESTONE_DATA_DIR ? stateDir : resolve(stateDir, ".lodestone");

export function workspaceDataPath(root: string, name: string) {
  return resolve(root, ".lodestone", name);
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
