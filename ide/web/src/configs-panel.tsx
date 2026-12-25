import { useState } from "react";
import type { ConfigSpecEntry, Snapshot, WorkspaceConfigFile } from "@lodestone/protocol";

const sides = ["All", "Common", "Client", "Server"] as const;
const emptySpecs: ConfigSpecEntry[] = [];

export function configPath(path: string) {
  return path.replaceAll("\\", "/").replace(/^(?:.*\/)?(?:defaultconfigs|config)\//, "");
}

function modified(entry: ConfigSpecEntry) {
  return entry.liveValue !== undefined && JSON.stringify(entry.liveValue) !== JSON.stringify(entry.defaultValue);
}

function matchesSpec(entry: ConfigSpecEntry, query: string, modifiedOnly: boolean) {
  return (!modifiedOnly || modified(entry)) &&
    [entry.file, entry.key, entry.comment].some((value) => value?.toLowerCase().includes(query));
}

type OpenFile = (file: WorkspaceConfigFile) => void;

export function ConfigsSidebar({ files, snapshot, active, error, openFile, openMod }: {
  files: WorkspaceConfigFile[];
  snapshot?: Snapshot;
  active?: WorkspaceConfigFile;
  error: string;
  openFile: OpenFile;
  openMod: (modId: string, name: string) => void;
}) {
  const [view, setView] = useState<"files" | "specs">("files");
  const [fileSearch, setFileSearch] = useState("");
  const [specSearch, setSpecSearch] = useState("");
  const [side, setSide] = useState<typeof sides[number]>("All");
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const specs = snapshot?.configSpecs ?? emptySpecs;
  const folders = new Map<string, WorkspaceConfigFile[]>();
  const mods = new Map<string, number>();
  const names = new Map(snapshot?.mods?.map((mod) => [mod.id, mod.name]));
  const query = specSearch.trim().toLowerCase();
  for (const file of files) {
    if (side !== "All" && file.side !== side.toLowerCase()) continue;
    if (!file.relativePath.toLowerCase().includes(fileSearch.trim().toLowerCase())) continue;
    const folder = file.folder || "Config";
    folders.set(folder, [...(folders.get(folder) ?? []), file]);
  }
  for (const entry of specs) {
    const modMatches = [entry.modId, names.get(entry.modId)].some((value) => value?.toLowerCase().includes(query));
    if (matchesSpec(entry, modMatches ? "" : query, modifiedOnly)) {
      mods.set(entry.modId, (mods.get(entry.modId) ?? 0) + 1);
    }
  }

  return <>
    <div className="sidebar-controls">
      <div className="pills" role="group" aria-label="Config view">
        <button aria-pressed={view === "files"} onClick={() => setView("files")}>Pack Files ({files.length})</button>
        <button aria-pressed={view === "specs"} onClick={() => setView("specs")}>Live Specs ({specs.length})</button>
      </div>
      {view === "files" ? <>
        <input type="search" aria-label="Search config files" placeholder="Search config files" value={fileSearch}
          onChange={(event) => setFileSearch(event.target.value)} />
        <div className="pills" role="group" aria-label="Config file side">
          {sides.map((option) => <button key={option} aria-pressed={side === option}
            onClick={() => setSide(option)}>{option}</button>)}
        </div>
      </> : <>
        <input type="search" aria-label="Search live specs" placeholder="Search live specs" value={specSearch}
          onChange={(event) => setSpecSearch(event.target.value)} />
        <label className="config-check"><input type="checkbox" checked={modifiedOnly}
          onChange={(event) => setModifiedOnly(event.target.checked)} /> Modified Only</label>
      </>}
    </div>
    <div className="sidebar-scroll">
      {view === "files" ? <>
        {error && <p className="pane-message" role="alert">{error}</p>}
        {!error && !folders.size && <p className="pane-message">No matching config files.</p>}
        {[...folders].sort(([a], [b]) => a.localeCompare(b)).map(([folder, entries]) => <section key={folder}>
          <div className="config-folder">{folder}</div>
          {entries.map((file) => <button className="tree-entry config-file" key={file.relativePath} title={file.relativePath}
            aria-current={file.relativePath === active?.relativePath && file.rootKind === active.rootKind ? "true" : undefined}
            onClick={() => openFile(file)}><span>{file.name}</span>{file.side !== "common" && <small className={`override-side ${file.side}`}>{file.side}</small>}</button>)}
        </section>)}
      </> : <>
        {!mods.size && <p className="pane-message">No matching live specs.</p>}
        {[...mods].sort(([a], [b]) => (names.get(a) ?? a).localeCompare(names.get(b) ?? b)).map(([id, count]) =>
          <button className="tree-entry" key={id} onClick={() => openMod(id, names.get(id) ?? id)}>
            {names.get(id) ?? id} ({count})
          </button>)}
      </>}
    </div>
  </>;
}

export function ConfigSpecView({ modId, name, specs, files, openFile }: {
  modId: string;
  name: string;
  specs: ConfigSpecEntry[];
  files: WorkspaceConfigFile[];
  openFile: OpenFile;
}) {
  const [search, setSearch] = useState("");
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const groups = new Map<string, ConfigSpecEntry[]>();
  for (const entry of specs) {
    if (entry.modId !== modId || !matchesSpec(entry, search.trim().toLowerCase(), modifiedOnly)) continue;
    const entries = groups.get(entry.file) ?? [];
    entries.push(entry);
    groups.set(entry.file, entries);
  }
  return <section className="config-spec-view">
    <h2>{name} Config Specs</h2>
    <div className="config-spec-toolbar">
      <input type="search" aria-label="Filter config specs" placeholder="Filter config specs" value={search}
        onChange={(event) => setSearch(event.target.value)} />
      <label className="config-check"><input type="checkbox" checked={modifiedOnly}
        onChange={(event) => setModifiedOnly(event.target.checked)} /> Modified Only</label>
    </div>
    {!groups.size && <p>No matching config specs.</p>}
    {[...groups].map(([path, entries]) => {
      const filePath = configPath(path);
      const matches = files.filter(({ folder, name: fileName }) => (folder ? `${folder}/${fileName}` : fileName) === filePath);
      const override = matches.find(({ side }) => side === (filePath.endsWith("-client.toml") ? "client" : "common")) ?? matches[0];
      return <section className="config-spec-group" key={path}>
        <header><h3>{path}</h3>{override && <button onClick={() => openFile(override)}>Open Override File</button>}</header>
        {entries.map((entry) => <article className={modified(entry) ? "config-spec is-modified" : "config-spec"} key={entry.key}>
          <strong>{entry.key}</strong>
          <div className="config-values">
            <div>Current <code>{entry.liveValue === undefined ? "Unavailable" : JSON.stringify(entry.liveValue)}</code></div>
            <div>Default <code>{JSON.stringify(entry.defaultValue)}</code></div>
          </div>
          <small>{Array.isArray(entry.defaultValue) ? "array" : typeof entry.defaultValue}
            {entry.range && ` · ${entry.range.min} to ${entry.range.max}`}</small>
          {entry.comment && <p>{entry.comment}</p>}
        </article>)}
      </section>;
    })}
  </section>;
}
