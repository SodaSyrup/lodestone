import { useEffect, useState } from "react";
import type { CliActionResult, PakkuSummary } from "@lodestone/protocol";
import { postJson } from "./api";
import { getJson } from "./compare";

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
  return <div className="pills prism-actions" role="group" aria-label={label}>
    <span>{label}</span>
    {["All", ...options].map((value) => <button key={value} type="button" aria-pressed={selected === value}
      onClick={() => select(value)}>{value}</button>)}
  </div>;
}

export function PakkuPanel({ active, packPath, instancePath, workspaceRevision, openWorkspace, onCommand, onPackChange }: {
  active: boolean;
  packPath?: string | null;
  instancePath?: string | null;
  workspaceRevision: number;
  openWorkspace: () => void;
  onCommand: () => void;
  onPackChange: () => void;
}) {
  const [summary, setSummary] = useState<PakkuSummary>();
  const [search, setSearch] = useState("");
  const [side, setSide] = useState("All");
  const [type, setType] = useState("All");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!active || busy) return;
    const controller = new AbortController();
    void getJson<PakkuSummary>("/api/pakku", controller.signal).then((next) => {
      if (!controller.signal.aborted) setSummary(next);
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [active, busy, workspaceRevision]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (error) {
      setError((error as Error).message);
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

  const query = search.trim().toLowerCase();
  const projects = (summary?.projects ?? []).map((project) => {
    const rawSide = project.side?.toUpperCase() ?? "BOTH";
    const rawType = project.type ?? "";
    return { ...project, side: sides.includes(rawSide) ? rawSide : "BOTH", type: projectTypes[rawType] ?? rawType };
  }).filter((project) => (side === "All" || side === project.side) && (type === "All" || type === project.type)
    && [project.name, project.id, project.fileName, project.modrinthSlug, project.curseforgeSlug]
      .some((value) => value?.toLowerCase().includes(query)));
  const canSync = packPath && instancePath && packPath !== instancePath;

  return <section className="prism-panel pakku-panel" aria-label="Pakku Manager" hidden={!active}>
    {error && <p className="pack-error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {!summary && !error && <p role="status">Loading Pakku pack…</p>}
    {summary && !summary.hasManifest && <div className="pakku-card">
      <p>The pack source folder must contain pakku.json.</p>
      <button onClick={openWorkspace}>Open Workspace Settings</button>
    </div>}
    {summary?.hasManifest && <>
      <form className="pakku-card" key={JSON.stringify(metadataFields.map(([key]) => summary[key]))}
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const fields = Object.fromEntries(metadataFields.flatMap(([key]) => {
            const value = String(data.get(key)).trim();
            return value === (summary[key] ?? "") ? [] : [[key, value]];
          }));
          void run(async () => {
            setSummary(await postJson<PakkuSummary>("/api/pakku/metadata", fields));
            setMessage("Saved pakku.json.");
          });
        }}>
        <fieldset className="pakku-metadata prism-actions" disabled={busy}>
          {metadataFields.map(([key, label]) => <label key={key}>{label}
            <input name={key} defaultValue={summary[key] ?? ""} />
          </label>)}
          <button className="primary-button">Save pakku.json</button>
        </fieldset>
        <div className="prism-actions pakku-badges">
          <span className="change-badge">MC Versions {summary.mcVersions?.join(", ") || "Unknown"}</span>
          <span className="change-badge">Loaders {Object.entries(summary.loaders ?? {}).map(([name, version]) => name + " " + version).join(", ") || "Unknown"}</span>
          <span className="change-badge">Target {summary.target ?? "Unknown"}</span>
          {!summary.hasLockfile && <span className="change-badge">No lockfile</span>}
        </div>
      </form>
      <div className="pakku-card prism-actions">
        <form className="prism-actions pakku-add" onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            await command("add", [input.trim()], "Project added.");
            setInput("");
          });
        }}>
          <input aria-label="Add Project" placeholder="Project slug or URL" value={input} disabled={busy}
            onChange={(event) => setInput(event.target.value)} />
          <button disabled={busy || !input.trim() || input.trim().startsWith("-")}>Add</button>
        </form>
        <button disabled={busy} onClick={() => void run(() => command("fetch", ["--shelve"], "Fetch complete."))}>Fetch</button>
        <button disabled={busy} onClick={() => void run(() => command("update", ["--all"], "Update complete."))}>Update All</button>
        <button disabled={busy} onClick={() => void run(() => command("export", [], "Export complete."))}>Export</button>
        {canSync && <button disabled={busy} onClick={() => void run(async () => {
          const result = await postJson<{ copied: number }>("/api/workspace/sync-overrides", {});
          setMessage(`Copied ${result.copied} override files.`);
          onPackChange();
        })}>Sync Overrides</button>}
      </div>
      <div className="pakku-card pakku-filters">
        <input type="search" aria-label="Search projects" placeholder="Search projects" value={search}
          onChange={(event) => setSearch(event.target.value)} />
        <FilterPills label="Side" options={sides} selected={side} select={setSide} />
        <FilterPills label="Type" options={types} selected={type} select={setType} />
      </div>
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
    </>}
  </section>;
}
