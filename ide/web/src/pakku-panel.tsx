import { useEffect, useState } from "react";
import type { CliActionResult, PakkuSummary } from "@lodestone/protocol";
import { postJson } from "./api";
import { getJson } from "./compare";

import { WorkspaceModal } from "./workspace";

const sides = ["BOTH", "CLIENT", "SERVER"];
const types = ["MOD", "RESOURCEPACK", "SHADERPACK"];
const projectTypes: Record<string, string> = { RESOURCE_PACK: "RESOURCEPACK", SHADER: "SHADERPACK", SHADER_PACK: "SHADERPACK" };
const metadataFields = [["name", "Pack Name"], ["version", "Version"], ["author", "Author"]] as const;
const sourceNames: Record<string, string> = { modrinth: "Modrinth", curseforge: "CurseForge" };

function FilterPills({ label, options, selected, select }: {
  label: string;
  options: string[];
  selected: string;
  select: (value: string) => void;
}) {
  return <div className="pills" role="group" aria-label={label}>
    <span>{label}</span>
    {["All", ...options].map((value) => <button key={value} type="button" aria-pressed={selected === value}
      onClick={() => select(value)}>{value}</button>)}
  </div>;
}

export function usePakku(workspaceRevision: number, onCommand: () => void, onPackChange: () => void) {
  const [result, setResult] = useState<{ workspaceRevision: number; summary: PakkuSummary }>();
  const summary = result?.workspaceRevision === workspaceRevision ? result.summary : undefined;
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (busy) return;
    setLoadError("");
    const controller = new AbortController();
    void getJson<PakkuSummary>("/api/pakku", controller.signal).then((next) => {
      if (!controller.signal.aborted) setResult({ workspaceRevision, summary: next });
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setLoadError(error.message);
    });
    return () => controller.abort();
  }, [busy, workspaceRevision]);

  function setSummary(summary: PakkuSummary) {
    setResult({ workspaceRevision, summary });
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setActionError("");
    setMessage("");
    try {
      await action();
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function command(action: string, args: string[], success: string) {
    onCommand();
    try {
      const result = await postJson<CliActionResult>("/api/cli/pakku", { action, args });
      if (!result.ok) throw new Error(`Pakku exited with code ${result.exitCode}. See Bridge Output.`);
      setMessage(success);
    } finally {
      onPackChange();
    }
  }

  return { summary, setSummary, busy, error: actionError || loadError, message, setMessage, run, command, onPackChange };
}

type PakkuControls = ReturnType<typeof usePakku>;
type PakkuViewProps = { pakku: PakkuControls; openWorkspace: () => void };

function PakkuStatus({ summary, error, message }: PakkuControls) {
  return <>
    {error && <p className="pack-error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {!summary && !error && <p role="status">Loading Pakku pack…</p>}
  </>;
}

function MissingManifest({ openWorkspace }: Pick<PakkuViewProps, "openWorkspace">) {
  return <div className="pakku-card">
    <p>The pack source folder must contain pakku.json.</p>
    <button onClick={openWorkspace}>Open Workspace Settings</button>
  </div>;
}

export function PakkuDialog({ pakku, close, instancePath, openWorkspace, openSidebar }: PakkuViewProps & {
  close: () => void;
  instancePath?: string | null;
  openSidebar: () => void;
}) {
  const { summary, setSummary, busy, run, command, setMessage, onPackChange } = pakku;
  const [draftOverrides, setDraftOverrides] = useState<string[]>();
  const [directory, setDirectory] = useState("");
  const overrides = draftOverrides ?? summary?.overrides ?? [];
  const canSync = summary?.packPath && instancePath && summary.packPath !== instancePath;
  const canAdd = !!directory.trim() && !overrides.includes(directory.trim());

  function addDirectory() {
    if (!canAdd) return;
    setDraftOverrides([...overrides, directory.trim()]);
    setDirectory("");
  }

  return <WorkspaceModal className="manager-dialog" title="Pakku" titleId="pakku-title" close={close}>
    <PakkuStatus {...pakku} />
    {summary && !summary.hasManifest && <MissingManifest openWorkspace={openWorkspace} />}
    {summary?.hasManifest && <>
      <form className="pakku-card" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const fields = Object.fromEntries(metadataFields.flatMap(([key]) => {
          const value = String(data.get(key)).trim();
          return value === (summary[key] ?? "") ? [] : [[key, value]];
        }));
        void run(async () => {
          setSummary(await postJson<PakkuSummary>("/api/pakku/metadata", {
            ...fields, ...(draftOverrides && { overrides: draftOverrides }),
          }));
          setDraftOverrides(undefined);
          setMessage("Saved pakku.json.");
          onPackChange();
        });
      }}>
        <fieldset className="pakku-metadata prism-actions" disabled={busy}>
          {metadataFields.map(([key, label]) => <label key={JSON.stringify([key, summary[key]])}>{label}
            <input name={key} defaultValue={summary[key] ?? ""} />
          </label>)}
        </fieldset>
        <div className="prism-actions pakku-badges">
          <span className="change-badge">MC Versions {summary.mcVersions?.join(", ") || "Unknown"}</span>
          <span className="change-badge">Loaders {Object.entries(summary.loaders ?? {}).map(([name, version]) => name + " " + version).join(", ") || "Unknown"}</span>
          <span className="change-badge">Target {summary.target ?? "Unknown"}</span>
          <span className="change-badge">{summary.hasLockfile ? "Lockfile present" : "No lockfile"}</span>
        </div>
        <fieldset className="pakku-overrides" disabled={busy}>
          <legend>Directory Overrides</legend>
          {overrides.length ? <ul>
            {overrides.map((path, index) => <li key={JSON.stringify([path, index])}>
              <code>{path}</code>
              <button type="button" aria-label={`Remove override ${path}`}
                onClick={() => setDraftOverrides(overrides.filter((_, position) => position !== index))}>Remove</button>
            </li>)}
          </ul> : <p>No override directories.</p>}
          <div className="prism-actions">
            <input aria-label="Override directory path" placeholder="Relative directory path" value={directory}
              onChange={(event) => setDirectory(event.target.value)} onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addDirectory();
                }
              }} />
            <button type="button" disabled={!canAdd} onClick={addDirectory}>Add Directory</button>
            {canSync && <button type="button" onClick={() => void run(async () => {
              const result = await postJson<{ copied: number }>("/api/workspace/sync-overrides", {});
              setMessage(`Copied ${result.copied} override files.`);
              onPackChange();
            })}>Sync Overrides to Instance</button>}
          </div>
        </fieldset>
        <button className="primary-button" disabled={busy}>Save pakku.json</button>
      </form>
      <div className="pakku-card prism-actions">
        <button disabled={busy} onClick={() => void run(() => command("fetch", ["--shelve"], "Fetch complete."))}>Fetch</button>
        <button disabled={busy} onClick={() => void run(() => command("update", ["--all"], "Update complete."))}>Update All</button>
        <button disabled={busy} onClick={() => void run(() => command("export", [], "Export complete."))}>Export</button>
      </div>
    </>}
    <div><button onClick={openSidebar}>Open Pakku Sidebar</button></div>
  </WorkspaceModal>;
}

export function PakkuSidebar({ pakku, openWorkspace }: PakkuViewProps) {
  const { summary, setSummary, busy, run, command, setMessage, onPackChange } = pakku;
  const [search, setSearch] = useState("");
  const [side, setSide] = useState("All");
  const [type, setType] = useState("All");
  const [input, setInput] = useState("");
  const query = search.trim().toLowerCase();
  const projects = (summary?.projects ?? []).map((project) => {
    const rawSide = project.side?.toUpperCase() ?? "BOTH";
    const rawType = project.type ?? "";
    return { ...project, side: sides.includes(rawSide) ? rawSide : "BOTH", type: projectTypes[rawType] ?? rawType };
  }).filter((project) => (side === "All" || side === project.side) && (type === "All" || type === project.type)
    && [project.name, project.id, project.fileName, project.modrinthSlug, project.curseforgeSlug]
      .some((value) => value?.toLowerCase().includes(query)));

  return <>
    <div className="sidebar-controls pakku-controls">
      <PakkuStatus {...pakku} />
      {summary && !summary.hasManifest && <MissingManifest openWorkspace={openWorkspace} />}
      {summary?.hasManifest && <>
        <form className="prism-actions pakku-add" onSubmit={(event) => {
          event.preventDefault();
          if (busy || !input.trim() || input.trim().startsWith("-")) return;
          void run(async () => {
            await command("add", [input.trim()], "Project added.");
            setInput("");
          });
        }}>
          <input aria-label="Add Project" placeholder="Project slug or URL" value={input} disabled={busy}
            onChange={(event) => setInput(event.target.value)} />
          <button disabled={busy || !input.trim() || input.trim().startsWith("-")}>Add</button>
        </form>
        <div className="pakku-filters">
          <input type="search" aria-label="Search projects" placeholder="Search projects" value={search}
            onChange={(event) => setSearch(event.target.value)} />
          <FilterPills label="Side" options={sides} selected={side} select={setSide} />
          <FilterPills label="Type" options={types} selected={type} select={setType} />
        </div>
      </>}
    </div>
    {summary?.hasManifest && <div className="sidebar-scroll pakku-sidebar-scroll">
      {!projects.length && <p>{summary.projects.length ? "No matching projects." : "No Pakku projects found."}</p>}
      <div className="pakku-projects">
        {projects.map((project) => {
          const name = project.name ?? project.id;
          const slugs = [...new Set([project.modrinthSlug, project.curseforgeSlug, project.id].filter(Boolean))];
          const canRemove = /^[\w][\w.-]*$/.test(project.id) && project.id !== "prj";
          return <article className="pakku-card pakku-project" key={project.id} aria-label={name}>
            <div className="pakku-project-info">
              <strong>{name}</strong>
              <small>{slugs.join(" · ")}</small>
              <div className="prism-actions">
                {project.type && <span className="change-badge">{project.type}</span>}
                {project.source?.split(", ").map((source) => <span className="change-badge" key={source}>
                  {sourceNames[source] ?? source}
                </span>)}
              </div>
              {project.fileName && <small>{project.fileName}</small>}
            </div>
            <div className="prism-actions">
              <select aria-label={`Side for ${name}`} value={project.side} disabled={busy} onChange={(event) => {
                const side = event.target.value;
                void run(async () => {
                  setSummary(await postJson<PakkuSummary>("/api/pakku/project-side", { id: project.id, side }));
                  setMessage(`Saved side for ${name}.`);
                  onPackChange();
                });
              }}>
                {sides.map((value) => <option key={value}>{value}</option>)}
              </select>
              <button disabled={busy || !canRemove} onClick={() => {
                if (window.confirm(`Remove ${name} from the pack?`)) {
                  void run(() => command("remove", [project.id], `Removed ${name}.`));
                }
              }}>Remove</button>
            </div>
          </article>;
        })}
      </div>
    </div>}
  </>;
}
