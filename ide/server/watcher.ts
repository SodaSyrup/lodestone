import { realpathSync, lstatSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import type { PendingChange, ReloadScope } from "@lodestone/protocol";
import { overrideRelativePath, overridePrefixes, isIgnored, isWorkspaceDirectory, workspaceFiles } from "./files";
import { classifyReloadScope } from "./reload-scope";

function signature(root: string, path: string) {
  const stat = lstatSync(join(root, path), { throwIfNoEntry: false, bigint: true });
  return stat?.isFile() ? `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}` : undefined;
}

const watchedFolders = ["config", "mods", "resourcepacks", "kubejs", "datapacks"];
const manifests = ["pakku.json", "pakku-lock.json"];

function relevantEvent(file: string) {
  if (isIgnored(file)) return false;
  const path = file.replaceAll("\\", "/");
  const [first] = overrideRelativePath(path).split("/");
  return watchedFolders.includes(first) || manifests.includes(first) ||
    overridePrefixes.some((prefix) => prefix.startsWith(path + "/"));
}

export class WorkspaceWatcher {
  private watcher?: FSWatcher;
  private root?: string;
  private timer?: ReturnType<typeof setTimeout>;
  private pending = new Map<string, ReloadScope>();
  private baseline = new Map<string, ReturnType<typeof signature>>();
  private current = new Map<string, ReturnType<typeof signature>>();

  constructor(private readonly onChange: () => void, private readonly onError: (message: string) => void) {}

  get changes(): PendingChange[] {
    return [...this.pending].map(([path, scope]) => ({ path, scope })).sort((a, b) => a.path.localeCompare(b.path));
  }

  start(root: string | null) {
    this.watcher?.close();
    clearTimeout(this.timer);
    this.pending.clear();
    this.baseline.clear();
    this.current.clear();
    this.root = undefined;
    if (!root) return;
    try {
      this.root = realpathSync(root);
      this.watcher = watch(this.root, { recursive: true }, (_event, file) => {
        if (file && !relevantEvent(file)) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          try {
            this.rescan();
            this.onChange();
          } catch {
            this.onError("Could not scan workspace changes.");
          }
        }, 150);
      });
      this.watcher.on("error", () => this.onError("The workspace watcher stopped."));
      this.current = this.scan();
      this.baseline = new Map(this.current);
    } catch {
      this.watcher?.close();
      this.root = undefined;
      this.onError("Could not watch the workspace folder.");
    }
  }

  private scan() {
    const current = new Map<string, ReturnType<typeof signature>>();
    const root = this.root;
    if (!root) return current;
    for (const prefix of ["", ...overridePrefixes]) {
      for (const name of watchedFolders) {
        const folder = prefix + name;
        if (!isWorkspaceDirectory(root, folder)) continue;
        for (const path of workspaceFiles(root, folder)) {
          if (!classifyReloadScope(overrideRelativePath(path))) continue;
          const value = signature(root, path);
          if (value) current.set(path, value);
        }
      }
    }
    for (const file of manifests) {
      const value = signature(root, file);
      if (value) current.set(file, value);
    }
    return current;
  }

  private rescan() {
    this.current = this.scan();
    this.pending.clear();
    for (const path of new Set([...this.baseline.keys(), ...this.current.keys()])) {
      const scope = classifyReloadScope(overrideRelativePath(path));
      if (scope && this.baseline.get(path) !== this.current.get(path)) this.pending.set(path, scope);
    }
  }

  markApplied(changes: ReadonlyMap<string, ReturnType<typeof signature>>) {
    for (const [path, value] of changes) {
      if (value === undefined) this.baseline.delete(path);
      else this.baseline.set(path, value);
      if (this.current.get(path) === value) this.pending.delete(path);
    }
  }

  capture(scope: ReloadScope) {
    this.rescan();
    return new Map(this.changes.filter((change) => change.scope === scope).map(({ path }) => [path, this.current.get(path)]));
  }
}
