import { useEffect, useState } from "react";
import type { CliActionResult, PakkuLoader, PakkuSummary } from "@lodestone/protocol";
import { postJson } from "./api";
import { getJson } from "./compare";

import { WorkspaceModal } from "./workspace";

const sides = ["BOTH", "CLIENT", "SERVER"];
const types = ["MOD", "RESOURCEPACK", "SHADERPACK"];
const projectTypes: Record<string, string> = { RESOURCE_PACK: "RESOURCEPACK", SHADER: "SHADERPACK", SHADER_PACK: "SHADERPACK" };
const metadataFields = [["name", "Pack Name"], ["version", "Version"], ["author", "Author"]] as const;
const packFields = [...metadataFields, ["description", "Description"]] as const;;
const publishFields = [
  ["modrinth", "Modrinth ID"], ["curseforge", "CurseForge ID"],
  ["changelog", "Changelog Path"], ["metadata", "Metadata Path"],
] as const;
const releaseTypes = ["release", "beta", "alpha"];
const targets = { multiplatform: "Multiplatform", modrinth: "Modrinth", curseforge: "CurseForge" };
export const pakkuLoaderLabels: Record<PakkuLoader, string> = {
  neoforge: "NeoForge", fabric: "Fabric", forge: "Forge", quilt: "Quilt",
};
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

function PakkuList({ items, onChange, itemLabel, addLabel }: {
  items: string[];
  onChange: (items: string[]) => void;
  itemLabel: string;
  addLabel: string;
}) {
  const [input, setInput] = useState("");
  const value = input.trim();
  const canAdd = !!value && !items.includes(value);

  function add() {
    if (!canAdd) return;
    onChange([...items, value]);
    setInput("");
  }

  return <>
    {!!items.length && <ul className="pakku-list">
      {items.map((item, index) => <li key={JSON.stringify([item, index])}>
        <code>{item}</code>
        <button type="button" aria-label={`Remove ${itemLabel.toLowerCase()} ${item}`}
          onClick={() => onChange(items.filter((_, position) => position !== index))}>×</button>
      </li>)}
    </ul>}
    <div className="prism-actions pakku-input-row">
      <input aria-label={itemLabel} placeholder={itemLabel} value={input}
        onChange={(event) => setInput(event.target.value)} onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            add();
          }
        }} />
      <button type="button" disabled={!canAdd} onClick={add}>{addLabel}</button>
    </div>
  </>;
}

export function PakkuDialog({ pakku, close, instancePath, openWorkspace, openSidebar }: PakkuViewProps & {
  close: () => void;
  instancePath?: string | null;
  openSidebar: () => void;
}) {
  const { summary, setSummary, busy, run, command, setMessage, onPackChange } = pakku;
  const [draftOverrides, setDraftOverrides] = useState<string[]>();
  const [draftVersions, setDraftVersions] = useState<string[]>();
  const [draftLoaders, setDraftLoaders] = useState<[string, string][]>();
  const loaders = draftLoaders ?? Object.entries(summary?.loaders ?? {});
  const availableLoaders = Object.keys(pakkuLoaderLabels).filter((name) => !loaders.some(([loader]) => loader === name));
  const canSync = summary?.packPath && instancePath && summary.packPath !== instancePath;

  function changeLoader(index: number, entry: [string, string]) {
    setDraftLoaders(loaders.map((loader, position) => position === index ? entry : loader));
  }

  return <WorkspaceModal className="manager-dialog" title="Pakku" titleId="pakku-title" close={close}>
    {summary && !summary.hasManifest && <MissingManifest openWorkspace={openWorkspace} />}
    {summary?.hasManifest && <form className="pakku-card pakku-settings" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const fields = Object.fromEntries(packFields.flatMap(([key]) => {
        const value = String(data.get(key)).trim();
        return value === (summary[key] ?? "") ? [] : [[key, value]];
      }));
      const publish = Object.fromEntries([...publishFields.map(([key]) => key), "releaseType" as const].flatMap((key) => {
        const value = String(data.get(key)).trim();
        return value === String(summary.publish?.[key] ?? "") ? [] : [[key, value]];
      }));
      const target = data.get("target");
      void run(async () => {
        setSummary(await postJson<PakkuSummary>("/api/pakku/metadata", {
          ...fields, ...(draftOverrides && { overrides: draftOverrides }),
          ...(Object.keys(publish).length > 0 && { publish }),
          ...(summary.hasLockfile && {
            ...(target && target !== summary.target && { target }),
            ...(draftVersions && { mcVersions: draftVersions }),
            ...(draftLoaders && { loaders: Object.fromEntries(draftLoaders) }),
          }),
        }));
        setDraftOverrides(undefined);
        setDraftVersions(undefined);
        setDraftLoaders(undefined);
        setMessage("Pakku settings saved.");
        onPackChange();
      });
    }}>
      <fieldset disabled={busy}>
        <legend>Pack Info</legend>
        <div className="prism-actions pakku-fields">
          {metadataFields.map(([key, label]) => <label key={JSON.stringify([key, summary[key]])}>{label}
            <input name={key} defaultValue={summary[key] ?? ""} />
          </label>)}
        </div>
        <label>Description
          <textarea key={summary.description} name="description" rows={3} defaultValue={summary.description ?? ""} />
        </label>
      </fieldset>
      {!summary.hasLockfile && <p>Minecraft settings require pakku-lock.json.</p>}
      <fieldset disabled={busy || !summary.hasLockfile}>
        <legend>Minecraft &amp; Loaders</legend>
        <label>Target Platform
          <select key={summary.target} name="target" defaultValue={summary.target ?? ""}>
            <option value="" disabled>Select a platform</option>
            {Object.entries(targets).map(([target, label]) => <option key={target} value={target}>{label}</option>)}
          </select>
        </label>
        <div role="group" aria-label="Minecraft Versions" className="pakku-field-group">
          <span>Minecraft Versions</span>
          <PakkuList items={draftVersions ?? summary.mcVersions ?? []} onChange={setDraftVersions}
            itemLabel="Minecraft version" addLabel="Add Version" />
        </div>
        <div role="group" aria-label="Mod Loaders" className="pakku-field-group">
          <span>Mod Loaders</span>
          {loaders.map(([name, version], index) => <div key={name} className="prism-actions pakku-input-row">
            <select aria-label={`Loader ${index + 1}`} value={name}
              onChange={(event) => changeLoader(index, [event.target.value, version])}>
              <option value={name}>{pakkuLoaderLabels[name as PakkuLoader] ?? name}</option>
              {availableLoaders.map((loader) => <option key={loader} value={loader}>{pakkuLoaderLabels[loader as PakkuLoader]}</option>)}
            </select>
            <input aria-label={`Version for ${name}`} placeholder="Loader version" required value={version}
              onChange={(event) => changeLoader(index, [name, event.target.value])} />
            <button type="button" aria-label={`Remove loader ${name}`}
              onClick={() => setDraftLoaders(loaders.filter((_, position) => position !== index))}>Remove</button>
          </div>)}
          <div><button type="button" disabled={!availableLoaders.length}
            onClick={() => setDraftLoaders([...loaders, [availableLoaders[0], ""]])}>Add Loader</button></div>
        </div>
      </fieldset>
      <fieldset disabled={busy}>
        <legend>Directory Overrides</legend>
        {summary.detectedOverrideDirs?.length ? <div className="pakku-field-group">
          <span>Detected folders</span>
          <ul className="pakku-list">
            {summary.detectedOverrideDirs.map((path) => <li key={path}><code>{path}/</code></li>)}
          </ul>
        </div> : <p>No override folders detected.</p>}
        <div className="pakku-field-group">
          <span>Override paths in pakku.json</span>
          <PakkuList items={draftOverrides ?? summary.overrides ?? []} onChange={setDraftOverrides}
            itemLabel="Relative directory path" addLabel="Add Directory" />
        </div>
      </fieldset>
      <fieldset disabled={busy}>
        <legend>Publish Settings (pakku.json)</legend>
        <div className="prism-actions pakku-fields">
          {publishFields.map(([key, label]) => <label key={JSON.stringify([key, summary.publish?.[key]])}>{label}
            <input name={key} defaultValue={summary.publish?.[key] ?? ""} />
          </label>)}
          <label>Release Type
            <select key={summary.publish?.releaseType} name="releaseType" defaultValue={summary.publish?.releaseType ?? ""}>
              <option value="">Default</option>
              {releaseTypes.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </label>
        </div>
      </fieldset>
      <div><button className="primary-button" disabled={busy}>Save Pakku Settings</button></div>
    </form>}
    <PakkuStatus {...pakku} />
    <div className="pakku-card prism-actions">
      {summary?.hasManifest && <>
        <button disabled={busy} onClick={() => void run(() => command("fetch", ["--shelve"], "Fetch complete."))}>Fetch</button>
        <button disabled={busy} onClick={() => void run(() => command("update", ["--all"], "Update complete."))}>Update All</button>
        <button disabled={busy} onClick={() => void run(() => command("export", [], "Export complete."))}>Export</button>
        <button disabled={busy || !canSync} onClick={() => void run(async () => {
          const result = await postJson<{ copied: number }>("/api/workspace/sync-overrides", {});
          setMessage(`Copied ${result.copied} override files.`);
          onPackChange();
        })}>Sync Overrides</button>
      </>}
      <button onClick={openSidebar}>Open Pakku Sidebar</button>
    </div>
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
