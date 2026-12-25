import { useState } from "react";
import type { KubeJsLogError, KubeJsScriptBucket, KubeJsScriptEntry, KubeJsSummary, ReloadScope } from "@lodestone/protocol";
import { postJson } from "./api";
import { Scope } from "./editor";

const packSides = ["common", "client", "server"] as const;
type PackSide = typeof packSides[number];
const scopes: Record<KubeJsScriptBucket, ReloadScope> = {
  server_scripts: "SERVER_DATA",
  startup_scripts: "GAME_RESTART",
  client_scripts: "CLIENT_ASSETS",
};
const bucketLabels = { server_scripts: "Server scripts", startup_scripts: "Startup scripts", client_scripts: "Client scripts" };
const buckets = Object.keys(scopes) as KubeJsScriptBucket[];
const starters = {
  server_scripts: { recipes: "Recipes", tags: "Item tags", tooltips: "Tooltips", blank: "Blank" },
  startup_scripts: { custom_item: "Custom item", custom_block: "Custom block", blank: "Blank" },
  client_scripts: { tooltips: "Tooltips", blank: "Blank" },
};

export type KubeJsFile = Pick<KubeJsScriptEntry, "relativePath" | "root"> & { line?: number };

export function errorScript({ bucket, file }: KubeJsLogError, scripts: KubeJsScriptEntry[]) {
  const name = file?.replaceAll("\\", "/");
  if (!name) return;
  const candidates = scripts.filter((script) => script.bucket === bucket &&
    (script.relativePath.endsWith(`/${name}`) || script.relativePath === name || script.path === name));
  if (candidates.length === 1) return candidates[0];
}

export function KubeJsErrors({ errors, scripts, open }: {
  errors: KubeJsLogError[]; scripts: KubeJsScriptEntry[]; open: (file: KubeJsFile) => void;
}) {
  return <ul className="kubejs-errors">{errors.map((error, index) => {
    const { bucket, file, line, message } = error;
    const name = file?.replaceAll("\\", "/");
    const script = errorScript(error, scripts);
    const location = name ? `${name}${line ? `:${line}` : ""}` : bucket;
    return <li key={index}>
      {script ? <button className="reference-link" onClick={() => open({ ...script, line })}>{location}</button> : <strong>{location}</strong>}
      <span>{message}</span>
    </li>;
  })}</ul>;
}

export function KubeJsSidebar({ summary, error, active, canCreate, open, onCreate, onVisualRecipe }: {
  summary?: KubeJsSummary; error: string; active?: KubeJsFile; canCreate: boolean;
  open: (file: KubeJsFile) => void; onCreate: (file: KubeJsFile) => void; onVisualRecipe: () => void;
}) {
  const [bucket, setBucket] = useState<KubeJsScriptBucket>("server_scripts");
  const [template, setTemplate] = useState("recipes");
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [filter, setFilter] = useState("");
  const [sideFilter, setSideFilter] = useState<PackSide | "all">("all");
  const [chosenSide, setChosenSide] = useState<PackSide>();
  const folders = summary?.creationFolders;
  const side = chosenSide ?? (bucket === "client_scripts" && folders?.defaultClient ? "client" : "common");
  const folder = folders?.[side] ?? "kubejs";
  const query = filter.trim().toLowerCase();
  const errorCounts = new Map<string, number>();
  for (const error of summary?.errors ?? []) {
    const path = errorScript(error, summary?.scripts ?? [])?.relativePath;
    if (path) errorCounts.set(path, (errorCounts.get(path) ?? 0) + 1);
  }
  return <div className="sidebar-scroll">
    <div className="kubejs-toolbar">
      <button aria-expanded={showCreate} disabled={!canCreate} onClick={() => setShowCreate(!showCreate)}>+ New Script</button>
      <button className="primary-button" disabled={!canCreate} onClick={onVisualRecipe}>+ Visual Recipe</button>
      <input type="search" aria-label="Filter scripts" placeholder="Filter scripts..." value={filter}
        onChange={(event) => setFilter(event.target.value)} />
    </div>
    <div className="pills script-sides" role="group" aria-label="Script side">
      {(["all", ...packSides] as const).map(option => <button key={option} aria-pressed={sideFilter === option}
        onClick={() => setSideFilter(option)}>{option[0].toUpperCase() + option.slice(1)}</button>)}
    </div>
    {showCreate && <form className="sidebar-controls" aria-label="New script" onSubmit={async (event) => {
      event.preventDefault();
      setCreating(true);
      setCreateError("");
      try {
        const file = await postJson<KubeJsFile>("/api/kubejs/script", { bucket, name, template, overrideSide: folders ? side : undefined });
        setName("");
        setChosenSide(undefined);
        setSideFilter("all");
        setShowCreate(false);
        onCreate(file);
      } catch (error) {
        setCreateError((error as Error).message);
      } finally {
        setCreating(false);
      }
    }}>
      <label>Folder<select value={bucket} onChange={(event) => {
        const next = event.target.value as KubeJsScriptBucket;
        setBucket(next);
        setTemplate(Object.keys(starters[next])[0]);
      }}>{buckets.map((value) => <option key={value}>{value}</option>)}</select></label>
      {folders && <label>Side / Override Folder<select value={side} onChange={event => setChosenSide(event.target.value as PackSide)}>
        {packSides.map(option => <option key={option} value={option}>
          {option[0].toUpperCase() + option.slice(1)} ({folders[option].replace(/\/kubejs$/, "")})
        </option>)}
      </select></label>}
      <label>Template<select value={template} onChange={(event) => setTemplate(event.target.value)}>
        {Object.entries(starters[bucket]).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>Filename<input required maxLength={123} placeholder="example.js" value={name}
        onChange={(event) => setName(event.target.value)} /></label>
      <code className="script-path">{folder}/{bucket}/{name.trim().replace(/\.js$/i, "") || "example"}.js</code>
      <button className="primary-button" disabled={!canCreate || creating || !name.trim()}>
        {creating ? "Creating…" : "New Script"}
      </button>
      {createError && <p className="pane-message" role="alert">{createError}</p>}
    </form>}
    {error && <p className="pane-message" role="alert">{error}</p>}
    {summary && !summary.detected && <p className="pane-message">No KubeJS folder found.</p>}
    {buckets.map((bucket) => {
      const scripts = summary?.scripts.filter((script) => script.bucket === bucket &&
        (sideFilter === "all" || script.overrideSide === sideFilter)) ?? [];
      const visible = scripts.filter((script) => script.relativePath.toLowerCase().includes(query));
      return <details className="sidebar-group kubejs-group" key={bucket} open>
        <summary title={bucket}>{bucketLabels[bucket]} <Scope scope={scopes[bucket]} />
          <span className="tree-count">{scripts.length}</span>
        </summary>
        {visible.map((script) => {
          const path = script.relativePath.slice(script.relativePath.indexOf(`/${bucket}/`) + bucket.length + 2);
          const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
          const side = script.overrideSide ?? script.root;
          return <button className="tree-entry" key={script.root + script.relativePath} title={script.relativePath}
            aria-current={active?.relativePath === script.relativePath && active.root === script.root ? "true" : undefined}
            onClick={() => open(script)}>
            <span className="kubejs-script-name">{script.name}</span>
            {folder && <span className="script-folder">{folder}</span>}
            {side !== "common" && side !== "pack" && <small className={`override-side ${side}`}>{side}</small>}
            {errorCounts.has(script.relativePath) && <span className="kubejs-error-count"
              title="Script errors">{errorCounts.get(script.relativePath)}</span>}
          </button>;
        })}
        {!visible.length && <p className="pane-message">{query ? "No matching scripts." : "No scripts."}</p>}
      </details>;
    })}
    {!!summary?.detectedRoots?.length && <details className="sidebar-group">
      <summary>Folders</summary>
      {summary.detectedRoots.map(root => <div className="script-root" key={root.rootKind + root.folder}>
        {root.side !== "common" && <small className={`override-side ${root.side}`}>{root.side}</small>}
        <code className="script-path">{root.folder}</code>
      </div>)}
    </details>}
    <details className="sidebar-group" open>
      <summary>Script Errors <span className="tree-count">{summary?.errors.length ?? 0}</span></summary>
      {summary?.errors.length ? <KubeJsErrors errors={summary.errors} scripts={summary.scripts} open={open} />
        : <p className="pane-message">No script errors reported.</p>}
    </details>
  </div>;
}
