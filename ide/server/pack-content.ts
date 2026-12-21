import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import type { EmiStackGroup, PackContentEntry, PackContentSummary, WorkspaceConfig } from "@lodestone/protocol";
import { readArchive } from "./assets";
import { object, string } from "./local-json";

type ReadEntry = (name: string) => Buffer | undefined;

function directory(path: string) {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return false;
    throw error;
  }
}

function children(path: string) {
  return directory(path) ? readdirSync(path).sort((a, b) => a.localeCompare(b)) : [];
}

function readFolder(root: string): ReadEntry {
  return (name) => {
    try {
      return readFileSync(join(root, name));
    } catch {
      return undefined;
    }
  };
}

function json(bytes?: Buffer) {
  try {
    return bytes ? object(JSON.parse(bytes.toString("utf8"))) : {};
  } catch {
    return {};
  }
}

function descriptionText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(descriptionText).join("");
  if (!value || typeof value !== "object") return "";
  const { text, fallback, translate, extra } = object(value);
  return (string(text) ?? string(fallback) ?? string(translate) ?? "") + descriptionText(extra);
}

function collectGroup(namespace: string, file: string, read: ReadEntry, language: Record<string, unknown>, groups: Map<string, EmiStackGroup>) {
  const definition = json(read(file));
  const filename = basename(file, ".json");
  const id = string(definition.id) ?? `${namespace}:${filename}`;
  if (!Object.keys(definition).length || groups.has(id)) return;
  const items = new Set<string>();
  const tags = new Set<string>();
  const regexes = new Set<string>();
  function collect(value: unknown, kind?: string) {
    if (Array.isArray(value)) {
      for (const entry of value) collect(entry, kind);
      return;
    }
    const token = string(value);
    if (token) {
      if (kind === "regex") regexes.add(token);
      else if (kind === "tag" || token.startsWith("#") || token.startsWith("tag:")) tags.add(token.replace(/^(#|tag:)/, ""));
      else items.add(token.replace(/^item:/, ""));
      return;
    }
    const entry = object(value);
    if (entry.item !== undefined) collect(entry.item, "item");
    if (entry.tag !== undefined) collect(entry.tag, "tag");
    if (entry.regex !== undefined) collect(entry.regex, "regex");
    if (entry.contents !== undefined) collect(entry.contents, string(entry.type)?.split(":").at(-1) ?? kind);
  }
  collect(definition);
  if (!items.size && !tags.size && !regexes.size) return;
  const name = string(definition.name);
  const pretty = (id.split(":").at(-1) || filename).replace(/[_/-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
  groups.set(id, {
    id, name: string(language[name ?? id]) ?? string(language[id]) ?? name ?? pretty,
    items: [...items], tags: [...tags], regexes: [...regexes],
  });
}

export function scanPackContent({ packPath, instancePath }: WorkspaceConfig): PackContentSummary {
  const packs: PackContentEntry[] = [];
  const groups = new Map<string, EmiStackGroup>();
  const sourcePacks = new Set<string>();

  function scan(root: string, base: string, side: PackContentEntry["side"]) {
    function add(path: string, source: PackContentEntry["source"], format: PackContentEntry["format"],
      hasData: boolean, hasAssets: boolean, read: ReadEntry, groupFiles: Iterable<string>) {
      const name = source === "kubejs" ? "KubeJS" : basename(path).replace(/\.zip$/i, "");
      const key = `${source}:${name}`;
      const relativePath = relative(root, path);
      if (side !== "instance" || !sourcePacks.has(key)) {
        const metadata = object(json(read("pack.mcmeta")).pack);
        packs.push({
          id: `${side}:${relativePath}`, name, source, side, format, hasData, hasAssets, relativePath,
          packFormat: typeof metadata.pack_format === "number" ? metadata.pack_format : undefined,
          description: string(descriptionText(metadata.description)),
        });
        if (side !== "instance") sourcePacks.add(key);
      }
      const languages = new Map<string, Record<string, unknown>>();
      for (const file of groupFiles) {
        const namespace = /^assets\/([^/]+)\/stack_groups\/[^/]+\.json$/.exec(file)?.[1];
        if (!namespace) continue;
        if (!languages.has(namespace)) languages.set(namespace, json(read(`assets/${namespace}/lang/en_us.json`)));
        collectGroup(namespace, file, read, languages.get(namespace)!, groups);
      }
    }

    function folder(path: string, source: PackContentEntry["source"]) {
      const assets = join(path, "assets");
      const hasData = directory(join(path, "data"));
      const hasAssets = directory(assets);
      if (source === "kubejs" && !hasData && !hasAssets) return;
      const groupFiles = children(assets).flatMap((namespace) =>
        children(join(assets, namespace, "stack_groups")).map((file) => `assets/${namespace}/stack_groups/${file}`));
      add(path, source, "folder", hasData, hasAssets, readFolder(path), groupFiles);
    }

    folder(join(base, "kubejs"), "kubejs");
    for (const [location, source] of [
      ["config/openloader/packs", "openloader"], ["resourcepacks", "resourcepack"],
    ] as const) {
      const parent = join(base, location);
      for (const name of children(parent)) {
        const path = join(parent, name);
        if (directory(path)) folder(path, source);
        else if (/\.zip$/i.test(name)) readArchive(path, (entries, read) => {
          const names = [...entries];
          add(path, source, "zip", names.some((entry) => entry.startsWith("data/")),
            names.some((entry) => entry.startsWith("assets/")), read, names);
        });
      }
    }
  }

  if (packPath) {
    scan(packPath, join(packPath, ".pakku/client-overrides"), "client");
    scan(packPath, join(packPath, ".pakku/overrides"), "common");
    scan(packPath, join(packPath, "overrides"), "common");
    scan(packPath, packPath, "common");
  }
  if (instancePath && instancePath !== packPath) scan(instancePath, instancePath, "instance");
  return { packs, stackGroups: [...groups.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}
