import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { PakkuSummary, WorkspaceConfig } from "@lodestone/protocol";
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

export function pakkuSummary(packPath: string | null): PakkuSummary {
  if (!packPath) return { detected: false, packPath, projectCount: 0, mods: [] };
  const manifest = join(packPath, "pakku.json");
  const lock = join(packPath, "pakku-lock.json");
  const configProjects = list(readPackFile(manifest).projects);
  const projects = list(readPackFile(lock).projects);
  const catalog = new Map<string, Record<string, unknown>>();
  for (const raw of [...configProjects, ...projects]) {
    const project = object(raw);
    const key = string(project.pakku_id) ?? platformValue(project.id) ?? platformValue(project.slug);
    if (key) catalog.set(key, { ...catalog.get(key), ...project });
  }
  const aliases = new Map<string, string>();
  const entries = [...catalog].flatMap(([key, project]) => {
    if (string(project.type) && string(project.type)?.toLowerCase() !== "mod") return [];
    const id = string(project.mod_id) ?? platformValue(project.slug) ?? key;
    for (const alias of [key, id, platformValue(project.id), ...Object.values(object(project.id)),
      ...Object.values(object(project.slug)), ...list(project.pakku_links)]) {
      if (typeof alias === "string" && !aliases.has(alias)) aliases.set(alias, id);
    }
    return [{ id, project }];
  });
  const mods = entries.map(({ id, project }) => {
    const files = list(project.files).map(object);
    const dependencies = [...list(project.dependencies), ...list(project.required_dependencies),
      ...files.flatMap((file) => list(file.required_dependencies))].flatMap((dependency) => {
      const key = string(dependency) ?? platformValue(object(dependency).id);
      return key ? [aliases.get(key) ?? key] : [];
    });
    const sources = [...new Set(files.map((file) => string(file.type)).filter(Boolean))];
    return { id, name: platformValue(project.name), side: string(project.side)?.toLowerCase(),
      source: string(project.source) ?? (sources.join(", ") || undefined),
      version: string(project.version) ?? files.map((file) => string(file.version)).find(Boolean),
      dependencies: [...new Set(dependencies)].filter((dependency) => dependency !== id) };
  });
  return { detected: existsSync(manifest) || existsSync(lock), packPath, projectCount: catalog.size, mods };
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
