import { EditAnywhereContext } from "./context-menu";
import { matchObliteratorItem, type ObliteratorState } from "./obliterator";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { PROGRESSION_EXCLUDED_ITEMS, PROGRESSION_STAGES, type EquipmentProgressionResponse, type EquipmentTierEntry,
  type ItemEntry, type ModAuditEntry, type PackNoteEntry, type PakkuProject,
  type PakkuSummary, type PlatformProjectDetails, type ProgressionDirection, type ProgressionGraph,
  type ProgressionMilestone, type ProgressionMilestoneChange, type ProgressionStage } from "@lodestone/protocol";
import { getJson } from "./compare";
import { ModIcon, ModrinthSearch, PakkuProjectActions, pakkuProjectSide, pakkuProjectType, pakkuSides, pakkuTypes,
  type PakkuControls } from "./pakku-panel";
import { WorkspaceModal } from "./workspace";
import { postJson } from "./api";
import { AssetRevision, Slot, type SelectEntry, type VisualCatalog } from "./visuals";

function usePackData<T>(path: string, revision: number, version: string | number = 0, enabled = true, refresh: string | number = 0) {
  const key = JSON.stringify([path, revision, version]);
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void getJson<T>(path, controller.signal).then((data) => {
      if (!controller.signal.aborted) setResult({ key, data });
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setResult({ key, error: error.message });
    });
    return () => controller.abort();
  }, [path, key, enabled, refresh]);
  const current = result?.key === key ? result : undefined;
  return { data: current?.data, error: current?.error };
}

const presetTags = ["library", "performance", "worldgen", "tech", "qol", "client-only", "compat"];

type OpenMod = (id: string, name: string) => void;

function projectIcon(project: PakkuProject | undefined, icons: Record<string, string>) {
  const key = project?.modrinthId ?? project?.modrinthSlug;
  return key && Object.hasOwn(icons, key) ? icons[key] : undefined;
}

function ModNotes({ entry, onSave }: { entry: ModAuditEntry; onSave: () => void }) {
  const [saved, setSaved] = useState({ note: entry.note, tags: entry.customTags });
  const [note, setNote] = useState(entry.note);
  const [tags, setTags] = useState(entry.customTags);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const customTag = input.trim();
  const matchesTag = (candidate: string) => tags.some((tag) => tag.toLowerCase() === candidate.toLowerCase());
  const canAdd = !!customTag && tags.length < 30 && !matchesTag(customTag);
  const dirty = note !== saved.note || JSON.stringify(tags) !== JSON.stringify(saved.tags);

  function toggleTag(tag: string) {
    setTags(matchesTag(tag) ? tags.filter((value) => value.toLowerCase() !== tag.toLowerCase()) : [...tags, tag]);
  }

  function addTag() {
    if (!canAdd) return;
    toggleTag(customTag);
    setInput("");
  }

  return <section className="mod-panel">
    <h3>Notes &amp; Custom Tags</h3>
    <form className="mod-note-form" onSubmit={(event) => {
      event.preventDefault();
      if (busy || (!dirty && !canAdd)) return;
      setBusy(true);
      setError("");
      void postJson<PackNoteEntry>("/api/notes", {
        kind: "mod", targetId: entry.mod.id, note, tags: canAdd ? [...tags, customTag] : tags,
      }).then(({ note, tags }) => {
        setSaved({ note, tags });
        setNote(note);
        setTags(tags);
        if (canAdd) setInput("");
        onSave();
      }).catch((error: Error) => setError(error.message)).finally(() => setBusy(false));
    }}>
      <div className="mod-tags" role="group" aria-label="Tags">
        {[...presetTags, ...tags.filter((tag) => !presetTags.includes(tag.toLowerCase()))].map((tag) => {
          const selected = matchesTag(tag);
          return <button key={tag} type="button" aria-pressed={selected}
            disabled={busy || (!selected && tags.length >= 30)} onClick={() => toggleTag(tag)}>{tag}</button>;
        })}
      </div>
      <div className="mod-inline-field">
        <input aria-label="Custom tag" placeholder="Custom tag" maxLength={40} value={input} disabled={busy}
          onChange={(event) => setInput(event.target.value)} onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              addTag();
            }
          }} />
        <button type="button" disabled={busy || !canAdd} onClick={addTag}>Add tag</button>
      </div>
      <label>Quick Note<textarea rows={4} maxLength={4000} value={note} disabled={busy}
        onChange={(event) => setNote(event.target.value)} /></label>
      {error && <p className="pack-error" role="alert">{error}</p>}
      <button className="primary-button mod-note-save" disabled={busy || (!dirty && !canAdd)}>{busy ? "Saving…" : "Save"}</button>
    </form>
  </section>;
}

function DependencyList({ title, ids, entries, open }: {
  title: string; ids: string[]; entries: ModAuditEntry[]; open: OpenMod;
}) {
  const normalize = (id: string) => id.toLowerCase().replace(/[-_ ]/g, "");
  const mods = [...new Map(ids.map((id) => {
    const target = entries.find(({ mod }) => mod.id === id)
      ?? entries.find(({ mod, pakkuProjectId }) => normalize(mod.id) === normalize(id) || pakkuProjectId === id);
    return [target?.mod.id ?? id, target?.mod] as const;
  })).entries()];

  return <div className="mod-dependencies">
    <h4>{title}</h4>
    <div className="pack-chips">
      {mods.map(([id, mod]) => mod
        ? <button type="button" key={id} title={id} onClick={() => open(id, mod.name)}>{mod.name}</button>
        : <code key={id} title={id}>{id}</code>)}
      {!mods.length && <small>None</small>}
    </div>
  </div>;
}

function ModVersion({ project, version, fileName, pakku }: {
  project?: PakkuProject; version?: string; fileName?: string; pakku: PakkuControls;
}) {
  const update = project && pakku.updates?.entries[project.id];
  const pinned = project?.updateStrategy === "NONE" || update?.status === "pinned";
  const available = !pinned && update?.status === "update_available";
  const latest = update?.latestVersionNumber ?? update?.latestFileName;
  const status = pinned ? "Pinned" : available ? `Update available${latest ? `: ${latest}` : ""}`
    : update?.status === "up_to_date" ? "Up to date"
    : pakku.updates ? "Update status unavailable" : "Updates have not been checked";

  return <section className="mod-panel">
    <h3>Pakku &amp; Version</h3>
    {project && <div className="mod-property">
      <span>Side</span>
      <div className="mod-segments" role="group" aria-label="Pack side">
        {pakkuSides.map((side) => <button key={side} type="button" aria-pressed={pakkuProjectSide(project) === side}
          disabled={pakku.busy || pakku.checkingUpdates || !pakku.summary?.hasManifest} onClick={() => {
            if (pakkuProjectSide(project) === side) return;
            void pakku.run(async () => {
              pakku.setSummary(await postJson<PakkuSummary>("/api/pakku/project-side", { id: project.id, side }));
              pakku.setMessage(`Saved side for ${project.name ?? project.id}.`);
              pakku.onPackChange();
            });
          }}>{side}</button>)}
      </div>
    </div>}
    <dl className="mod-properties">
      <div><dt>Version</dt><dd>{version ?? "Unknown"}</dd></div>
      <div><dt>Locked file</dt><dd>{fileName ? <code>{fileName}</code> : "Unavailable"}</dd></div>
    </dl>
    <div className="mod-update-status" data-status={pinned ? "pinned" : update?.status}>{status}</div>
    {available && update.changelog && <div className="mod-changelog">
      <h4>Changelog</h4>
      <div className="platform-changelog" tabIndex={0}>{update.changelog}</div>
    </div>}
  </section>;
}

function ModMetadata({ details, loading, error, source }: {
  details?: PlatformProjectDetails; loading: boolean; error?: string; source?: string;
}) {
  return <section className="mod-panel">
    <h3>Project Links &amp; Metadata</h3>
    {loading && <p role="status">Loading Modrinth details…</p>}
    {error && <p className="pack-error" role="status">{error}</p>}
    {details ? <>
      <dl className="mod-properties">
        <div><dt>License</dt><dd>{details.license ?? "Unknown"}</dd></div>
        <div><dt>Client support</dt><dd className="mod-compatibility">{details.clientSide ?? "Unknown"}</dd></div>
        <div><dt>Server support</dt><dd className="mod-compatibility">{details.serverSide ?? "Unknown"}</dd></div>
        <div><dt>Followers</dt><dd>{details.followers.toLocaleString()}</dd></div>
      </dl>
      <div className="mod-actions">
        {([["Source Code", details.sourceUrl], ["Issues", details.issuesUrl], ["Wiki", details.wikiUrl]] as const)
          .map(([label, url]) => url && <ModLink key={label} url={url}>{label}</ModLink>)}
      </div>
    </> : !loading && !error && <p>{source ? `Source: ${source}` : "Project metadata unavailable."}</p>}
  </section>;
}

function ModLink({ url, children }: { url: string; children: string }) {
  return <a className="mod-link" href={url} target="_blank" rel="noreferrer">{children} <span aria-hidden="true">↗</span></a>;
}

export function ModCard({ entry, entries, icons, onSave, pakku, open }: {
  entry: ModAuditEntry; entries: ModAuditEntry[]; icons: Record<string, string>;
  onSave: () => void; pakku: PakkuControls; open: OpenMod;
}) {
  const { mod, source, requiredBy, isLibrary, isOrphanLibrary } = entry;
  const project = pakku.summary?.detected
    ? pakku.summary.projects.find(({ id }) => id === entry.pakkuProjectId) : undefined;
  const modrinthKey = project?.modrinthId ?? project?.modrinthSlug;
  const { data: details, error } = usePackData<PlatformProjectDetails>(
    `/api/platforms/project/${encodeURIComponent(modrinthKey ?? "")}`, 0, 0, !!modrinthKey,
  );
  const [confirmRemove, setConfirmRemove] = useState(false);
  const update = project && pakku.updates?.entries[project.id];
  const canUpdate = project?.updateStrategy !== "NONE" && update?.status === "update_available";
  const canRun = !!project && /^[\w][\w.-]*$/.test(project.id) && project.id !== "prj";
  const busy = pakku.busy || pakku.checkingUpdates;
  const modrinthUrl = details?.projectUrl ?? project?.modrinthUrl;
  const curseforgeUrl = project?.curseforgeUrl ?? (update?.platform === "curseforge" ? update.projectUrl : undefined);
  const requires = (mod.dependencies ?? []).filter(({ required, id }) => required !== false && id !== mod.id).map(({ id }) => id);

  return <article className="mod-card">
    <header className="mod-hero">
      <div className="mod-hero-top">
        <ModIcon name={mod.name} url={details?.iconUrl ?? projectIcon(project, icons)} size={56} />
        <div className="mod-hero-title">
          <h2>{mod.name}</h2>
          <code>{mod.id}{details?.slug && details.slug !== mod.id && ` / ${details.slug}`}</code>
        </div>
        <div className="mod-actions mod-hero-actions">
          {project && canUpdate && <button className="primary-button" disabled={busy || !canRun}
            onClick={() => void pakku.run(() => pakku.command("update", [project.id], `Updated ${mod.name}.`))}>Update</button>}
          {modrinthUrl && <ModLink url={modrinthUrl}>Modrinth</ModLink>}
          {curseforgeUrl && <ModLink url={curseforgeUrl}>CurseForge</ModLink>}
          {project && !confirmRemove && <button className="mod-danger" disabled={busy || !canRun}
            onClick={() => setConfirmRemove(true)}>Remove</button>}
        </div>
      </div>
      {details?.description && <p className="mod-description" title={details.description}>{details.description}</p>}
      <div className="pack-chips">
        {!project && mod.version && <span>{mod.version}</span>}
        {isLibrary && <span>Library</span>}
        {details && <><span className="mod-downloads">{details.downloads.toLocaleString()} downloads</span>
          {details.categories.map((category) => <span key={category}>{category}</span>)}</>}
      </div>
      {project && confirmRemove && <div className="mod-remove-confirm">
        <span>Remove {mod.name} from the pack?</span>
        <div className="mod-actions">
          <button autoFocus onClick={() => setConfirmRemove(false)}>Cancel</button>
          <button className="mod-danger" disabled={busy || !canRun} onClick={() => void pakku.run(async () => {
            await pakku.command("remove", [project.id], `Removed ${mod.name}.`);
            setConfirmRemove(false);
          })}>Remove mod</button>
        </div>
      </div>}
      {project && pakku.error && <p className="pack-error" role="alert">{pakku.error}</p>}
      {project && pakku.message && <p role="status">{pakku.message}</p>}
    </header>
    <div className="mod-card-grid">
      <div className="mod-card-column">
        {pakku.summary?.detected && <ModVersion project={project} version={mod.version ?? project?.version}
          fileName={update?.currentFile ?? project?.fileName} pakku={pakku} />}
        <ModNotes entry={entry} onSave={onSave} />
      </div>
      <div className="mod-card-column">
        <section className="mod-panel">
          <h3>Dependencies &amp; Audit</h3>
          {isOrphanLibrary && <div className="mod-orphan">
            <strong>Orphan Library</strong>
            <p>No required dependents or registry references in this snapshot.</p>
          </div>}
          <DependencyList title="Requires" ids={requires} entries={entries} open={open} />
          <DependencyList title="Required By" ids={requiredBy} entries={entries} open={open} />
          <dl className="mod-properties"><div><dt>Registry references</dt><dd>{entry.referencedByRegistries.toLocaleString()}</dd></div></dl>
        </section>
        <ModMetadata details={details} loading={!!modrinthKey && !details && !error} error={error} source={source} />
      </div>
    </div>
  </article>;
}

export function useModAudit(revision: number, workspaceRevision: number, snapshotId: string | undefined, enabled: boolean) {
  const [updates, setUpdates] = useState(0);
  const { data: entries, error } = usePackData<ModAuditEntry[]>(
    "/api/mods/audit", workspaceRevision, snapshotId, enabled, JSON.stringify([revision, updates]),
  );
  const { data: icons } = usePackData<Record<string, string>>("/api/platforms/icons", workspaceRevision, 0, enabled, revision);
  return { entries, error, icons: icons ?? {}, onSave: () => setUpdates((value) => value + 1) };
}

function ModFilter({ label, all, options, value, change }: {
  label: string; all: string; options: string[]; value: string; change: (value: string) => void;
}) {
  return <select aria-label={label} value={value} onChange={(event) => change(event.target.value)}>
    <option value="All">{all}</option>
    {options.map((option) => <option key={option}>{option}</option>)}
  </select>;
}

export function ModsSidebar({ entries, error, icons, activeId, open, pakku }: {
  entries?: ModAuditEntry[]; error?: string; icons: Record<string, string>; activeId?: string;
  pakku: PakkuControls; open: OpenMod;
}) {
  const [filter, setFilter] = useState("");
  const [side, setSide] = useState("All");
  const [type, setType] = useState("All");
  const [updateFilter, setUpdateFilter] = useState("All");
  const [adding, setAdding] = useState(false);
  const { summary, updates, busy, checkingUpdates, checkUpdates, updateError, run, command } = pakku;
  const projects = summary?.detected ? summary.projects : [];
  const projectsById = new Map(projects.map((project) => [project.id, project]));
  const auditedProjects = new Set(entries?.map(({ pakkuProjectId }) => pakkuProjectId));
  const query = filter.trim().toLowerCase();
  const lastChecked = updates && `Last checked ${new Date(updates.checkedAt).toLocaleString()}`;

  function matchesFilters(project?: PakkuProject, auditSide?: string, orphan?: boolean) {
    const update = project && updates?.entries[project.id];
    const pinned = project?.updateStrategy === "NONE" || update?.status === "pinned";
    const projectSide = project ? pakkuProjectSide(project) : auditSide?.toUpperCase() ?? "BOTH";
    return (side === "All" || side === projectSide)
      && (!summary?.detected || type === "All" || type === (project ? pakkuProjectType(project) : "MOD"))
      && (updateFilter !== "Updates" || (!pinned && update?.status === "update_available"))
      && (updateFilter !== "Pinned" || pinned)
      && (updateFilter !== "Orphans" || orphan);
  }

  function matchesSearch(values: (string | undefined)[], project?: PakkuProject) {
    return !query || [...values, project?.id, project?.name, project?.fileName, project?.version,
      project?.modrinthSlug, project?.curseforgeSlug].some((value) => value?.toLowerCase().includes(query));
  }

  const mods = entries?.flatMap((entry) => {
    const { mod, side, source, customTags, note, pakkuProjectId } = entry;
    const project = pakkuProjectId ? projectsById.get(pakkuProjectId) : undefined;
    const searchSide = project ? pakkuProjectSide(project) : side;
    return matchesFilters(project, side, entry.isOrphanLibrary)
      && matchesSearch([mod.id, mod.name, mod.version, searchSide, source, note, ...customTags], project)
      ? [{ entry, project }] : [];
  });
  const otherProjects = projects.filter((project) => !auditedProjects.has(project.id)
    && matchesFilters(project) && matchesSearch([pakkuProjectSide(project), pakkuProjectType(project)], project));

  return <>
    <div className="mod-sidebar-controls">
      <div className="mod-toolbar">
        <button disabled={busy || checkingUpdates || !summary?.hasLockfile} onClick={() => void checkUpdates()}
          title={summary?.hasLockfile ? lastChecked ?? undefined : "Set a pack source folder with pakku-lock.json."}>
          {checkingUpdates ? "Checking…" : "Check Updates"}{!checkingUpdates && !!updates?.updateCount &&
            <span className="mod-update-count">{updates.updateCount}</span>}
        </button>
        <button className="primary-button" disabled={busy || checkingUpdates || !summary?.hasManifest}
          title={summary?.hasManifest ? undefined : "Set a pack source folder with pakku.json."}
          onClick={() => setAdding(true)}>+ Add Mod</button>
      </div>
      <input type="search" aria-label="Filter mods, tags, or notes" placeholder="Filter mods, tags, or notes..."
        value={filter} onChange={(event) => setFilter(event.target.value)} />
      <div className="mod-filters">
        <ModFilter label="Side filter" all="All sides" options={pakkuSides} value={side} change={setSide} />
        {summary?.detected && <ModFilter label="Project type filter" all="All types" options={pakkuTypes} value={type} change={setType} />}
        <ModFilter label="Status filter" all="All statuses" options={summary?.detected ? ["Updates", "Pinned", "Orphans"] : ["Orphans"]}
          value={updateFilter} change={setUpdateFilter} />
      </div>
      {updateError && <p className="pack-error" role="alert">{updateError}</p>}
      {!adding && pakku.error && <p className="pack-error" role="alert">{pakku.error}</p>}
      {pakku.message && <p role="status">{pakku.message}</p>}
    </div>
    {adding && <WorkspaceModal className="mod-add-dialog" title="Add Mod from Modrinth" titleId="mod-add-title"
      close={() => setAdding(false)}>
      <ModrinthSearch key={JSON.stringify([summary?.minecraftVersion, summary?.loader])}
        busy={busy || checkingUpdates || !summary?.hasManifest} add={(slug) => void run(async () => {
          await command("add", [slug], "Project added.");
          setAdding(false);
        })} />
      {pakku.error && <p className="pack-error" role="alert">{pakku.error}</p>}
    </WorkspaceModal>}
    <div className="sidebar-scroll mod-sidebar-list">
      {error && <p role="alert" className="pane-message pack-error">{error}</p>}
      {!entries && !error && <p className="pane-message" role="status">Loading mod audit…</p>}
      {mods?.map(({ entry, project }) => {
        const { mod, side, isOrphanLibrary } = entry;
        const update = project && updates?.entries[project.id];
        const available = project?.updateStrategy !== "NONE" && update?.status === "update_available";
        const modSide = project ? pakkuProjectSide(project) : side?.toUpperCase() || "BOTH";
        return <button key={mod.id} className="mod-sidebar-row" aria-current={activeId === mod.id ? "true" : undefined}
          title={mod.id} onClick={() => open(mod.id, mod.name)}>
          <ModIcon name={mod.name} url={projectIcon(project, icons)} size={24} />
          <span className="mod-row-copy">
            <strong>{mod.name}</strong>
            <span className="mod-row-version">
              <small>{mod.version ?? project?.version ?? "Unknown version"}</small>
              {available && <span className="mod-status-dot" role="img" aria-label="Update available" title="Update available" />}
              {isOrphanLibrary && <span className="mod-status-dot mod-orphan-dot" role="img" aria-label="Orphan library" title="Orphan library" />}
            </span>
          </span>
          {modSide !== "BOTH" && <span className="mod-side-pill" data-side={modSide}>{modSide}</span>}
        </button>;
      })}
      {(entries || error) && otherProjects.map((project) => <article className="mod-project-row" key={project.id}>
        <div className="mod-project-title">
          <ModIcon name={project.name ?? project.id} url={projectIcon(project, icons)} size={24} />
          <strong>{project.name ?? project.id}</strong>
        </div>
        <div className="pack-chips">
          <span>{pakkuProjectType(project)}</span>{pakkuProjectSide(project) !== "BOTH" && <span>{pakkuProjectSide(project)}</span>}
          <span>{project.version ?? project.fileName ?? "Unknown version"}</span>
        </div>
        <PakkuProjectActions pakku={pakku} project={project} />
      </article>)}
      {mods && !mods.length && !otherProjects.length && <p className="pane-message">No mods or projects match this filter.</p>}
    </div>
  </>;
}

const progressionModes = ["Progression & Gear", "Crafting Tree"] as const;

export function useProgression(scope: string, revision: number, enabled: boolean, canvasOpen: boolean) {
  const [selection, setSelection] = useState<{ scope: string; id: string | null }>();
  const [mode, setMode] = useState<(typeof progressionModes)[number]>("Progression & Gear");
  const [direction, setDirection] = useState<ProgressionDirection>("requirements");
  const [depth, setDepth] = useState(3);
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState(false);
  const [saveError, setSaveError] = useState<{ scope: string; message: string }>();
  const focus = selection?.scope === scope ? selection.id : null;
  const overview = usePackData<ProgressionGraph>("/api/progression", revision, scope, enabled, refresh);
  const equipment = usePackData<EquipmentProgressionResponse>("/api/progression/equipment", revision, scope,
    canvasOpen && mode !== "Crafting Tree", refresh);
  const customView = !!focus || direction !== "requirements" || depth !== 3;
  const params = new URLSearchParams({ direction, depth: String(depth) });
  if (focus) params.set("focus", focus);
  const focused = usePackData<ProgressionGraph>(`/api/progression?${params}`, revision, scope, canvasOpen && customView && mode === "Crafting Tree", refresh);
  const view = customView ? focused : overview;

  async function saveProgression(path: string, change: ProgressionMilestoneChange | { tierId: string; stage: ProgressionStage | null }) {
    setPending(true);
    setSaveError(undefined);
    try {
      await postJson(path, change);
      setRefresh((value) => value + 1);
      return true;
    } catch (error) {
      setSaveError({ scope, message: error instanceof Error ? error.message : "Could not save the progression change." });
      return false;
    } finally {
      setPending(false);
    }
  }

  return { overview, equipment, mode, setMode, ...view, focus: focus ?? view.data?.focus ?? overview.data?.focus ?? null,
    setFocus: (id: string | null) => setSelection({ scope, id }), direction, setDirection, depth, setDepth, pending,
    save: (change: ProgressionMilestoneChange) => saveProgression("/api/progression/milestones", change),
    saveEquipment: (tierId: string, stage: ProgressionStage | null) =>
      saveProgression("/api/progression/stage", { tierId, stage }),
    saveError: saveError?.scope === scope ? saveError.message : undefined };
}

type ProgressionState = ReturnType<typeof useProgression>;

function ProgressionIcon({ item }: { item: ItemEntry }) {
  const revision = useContext(AssetRevision);
  const src = `/api/icon?${new URLSearchParams({ item: item.id, v: revision })}`;
  const [failed, setFailed] = useState("");
  return <span className="progression-icon" aria-hidden="true">
    {failed === src ? item.name.charAt(0) : <img alt="" loading="lazy" src={src} onError={() => setFailed(src)} />}
  </span>;
}

function milestoneStage(milestone?: ProgressionMilestone): ProgressionStage {
  return milestone?.stage ?? PROGRESSION_STAGES.find((stage) => stage === milestone?.tierName) ?? "Mid Game";
}

function StageSelect({ label, stage, disabled, change }: {
  label: string;
  stage: ProgressionStage;
  disabled?: boolean;
  change: (stage: ProgressionStage) => void;
}) {
  return <select aria-label={label} value={stage} disabled={disabled}
    onChange={(event) => change(event.target.value as ProgressionStage)}>
    {PROGRESSION_STAGES.map((stage) => <option key={stage}>{stage}</option>)}
  </select>;
}

function MilestoneForm({ item, state, milestone, close }: {
  item: ItemEntry;
  state: ProgressionState;
  milestone?: ProgressionMilestone;
  close: () => void;
}) {
  const [stage, setStage] = useState(milestoneStage(milestone));
  return <form className="milestone-form" onSubmit={(event) => {
    event.preventDefault();
    if (state.pending) return;
    const order = milestone?.order ?? (state.overview.data?.milestones.at(-1)?.order ?? -1) + 1;
    void state.save({ action: "pin", itemId: item.id, tierName: milestone?.tierName ?? stage, stage, order }).then((saved) => {
      if (saved) {
        state.setFocus(item.id);
        close();
      }
    });
  }}>
    <label>Stage<StageSelect label="Milestone stage" stage={stage} change={setStage} /></label>
    <div className="pack-actions">
      <button disabled={state.pending}>{milestone ? "Save stage" : "Pin milestone"}</button>
      <button type="button" onClick={close}>Cancel</button>
    </div>
  </form>;
}

export function ProgressionSidebar({ state, catalog, open }: { state: ProgressionState; catalog: VisualCatalog; open: () => void }) {
  const { data: overview, error } = state.overview;
  const [filter, setFilter] = useState("");
  const [editing, setEditing] = useState<string>();
  const query = filter.trim().toLowerCase();
  const matches = useMemo(() => query ? [...catalog.items.values()].filter(({ id, name }) =>
    !PROGRESSION_EXCLUDED_ITEMS.has(id) && (id.toLowerCase().includes(query) || name.toLowerCase().includes(query)))
    .sort((a, b) => Number(b.id === query || b.name.toLowerCase() === query) -
      Number(a.id === query || a.name.toLowerCase() === query) || a.name.localeCompare(b.name)) : [], [catalog, query]);
  const [limit, setLimit] = useState(30);
  const [showAllIssues, setShowAllIssues] = useState(false);
  const active = state.focus ? catalog.items.get(state.focus) : undefined;
  const milestones = overview?.milestones ?? [];
  const pinned = milestones.find(({ itemId }) => itemId === active?.id);
  function focus(id: string | null) {
    state.setFocus(id);
    state.setMode("Crafting Tree");
    setEditing(undefined);
    open();
  }

  function itemButton(item: ItemEntry) {
    return <button key={item.id} className="progression-result" title={item.id} aria-current={state.focus === item.id}
      onClick={() => focus(item.id)}><ProgressionIcon item={item} /><span>{item.name}</span></button>;
  }

  return <>
    <div className="sidebar-controls progression-search">
      <form onSubmit={(event) => {
        event.preventDefault();
        if (matches[0]) focus(matches[0].id);
      }}>
        <input type="search" aria-label="Find an item" placeholder="Find an item" value={filter}
          onChange={(event) => { setFilter(event.target.value); setLimit(30); }} />
      </form>
    </div>
    <div className="sidebar-scroll progression-sidebar">
      {error && <p className="pack-error" role="alert">{error}</p>}
      {!overview && !error && <p role="status">Loading progression…</p>}
      {query && <section>
        <h3>Search results</h3>
        {matches.slice(0, limit).map(itemButton)}
        {matches.length > limit && <button onClick={() => setLimit(limit + 30)}>Show more items</button>}
        {!matches.length && <p>No items match this search.</p>}
      </section>}
      {overview && <>
        <section>
          <h3>Pinned milestones</h3>
          <button onClick={() => focus(null)}>{milestones.some(({ itemId }) => catalog.items.has(itemId))
            ? "View All Milestones" : "Open Progression Graph"}</button>
          {milestones.map((milestone) => {
            const { itemId, tierName } = milestone;
            const item = catalog.items.get(itemId);
            return <div key={itemId} className="milestone-row">
              {item ? <button className="progression-result" title={itemId} aria-current={state.focus === itemId}
                onClick={() => focus(itemId)}><ProgressionIcon item={item} /><span><strong>{item.name}</strong><small>{milestoneStage(milestone)}</small></span></button>
                : <span className="milestone-missing" title={itemId}>{tierName}<small>{itemId}</small></span>}
              <button type="button" aria-label={`Unpin ${item?.name ?? itemId}`} title="Unpin milestone"
                disabled={state.pending} onClick={() => void state.save({ action: "unpin", itemId })}>×</button>
            </div>;
          })}
          {active && (editing === active.id
            ? <MilestoneForm key={active.id} item={active} state={state} milestone={pinned} close={() => setEditing(undefined)} />
            : <button disabled={state.pending} onClick={() => setEditing(active.id)}>{pinned ? "Edit stage" : "Pin focused item"}</button>)}
          {state.saveError && <p className="pack-error" role="alert">{state.saveError}</p>}
        </section>
        {!!overview.suggested.length && <section>
          <h3>Quick focus</h3>
          <div className="progression-quick">{overview.suggested.map(itemButton)}</div>
        </section>}
        {!!overview.issues.length && <section>
          <h3>Issues <span>{overview.issues.length}</span></h3>
          <p>No obtainable recipe path for these items.</p>
          <div className="progression-issues">{overview.issues.slice(0, showAllIssues ? undefined : 50).map(itemButton)}</div>
          {overview.issues.length > 50 && <button onClick={() => setShowAllIssues(!showAllIssues)}>
            {showAllIssues ? "Show fewer" : "Show all"}
          </button>}
        </section>}
      </>}
    </div>
  </>;
}

const cardWidth = 212;
const cardHeight = 78;
const columnGap = 88;
const rowStep = 100;
const graphPadding = 32;

function layoutProgression(graph: ProgressionGraph) {
  const outgoing = new Map<string, ProgressionGraph["edges"]>();
  for (const edge of graph.edges) {
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge);
    outgoing.set(edge.from, list);
  }
  const ranks = new Map<string, number>();
  function rank(id: string): number {
    const known = ranks.get(id);
    if (known !== undefined) return known;
    const edges = outgoing.get(id) ?? [];
    const result = Math.max(0, ...edges.map(({ to }) => rank(to) + 1));
    ranks.set(id, result);
    return result;
  }

  for (const { item } of graph.nodes) rank(item.id);
  const columns = Array.from({ length: 1 + Math.max(0, ...ranks.values()) }, () => new Map<string, string[]>());
  for (const { item } of graph.nodes) columns[rank(item.id)].set(item.id, []);
  const paths = graph.edges.map((edge, index) => {
    const stops = [edge.from];
    for (let column = rank(edge.from) - 1; column > rank(edge.to); column--) {
      const waypoint = `@${index}:${column}`;
      columns[column].set(waypoint, []);
      stops.push(waypoint);
    }
    stops.push(edge.to);
    for (let index = 0; index < stops.length - 1; index++) {
      columns[rank(edge.from) - index].get(stops[index])!.push(stops[index + 1]);
    }
    return { edge, stops };
  });

  const height = graphPadding * 2 + (Math.max(1, ...columns.map(({ size }) => size)) - 1) * rowStep + cardHeight;
  const width = graphPadding * 2 + columns.length * (cardWidth + columnGap) - columnGap;
  const positions = new Map<string, { x: number; y: number }>();
  columns.forEach((column, index) => {
    const x = graphPadding + (columns.length - index - 1) * (cardWidth + columnGap);
    const top = (height - ((column.size - 1) * rowStep + cardHeight)) / 2;
    const center = (links: string[]) => links.length
      ? links.reduce((total, link) => total + positions.get(link)!.y, 0) / links.length : height / 2;
    [...column].sort((a, b) => center(a[1]) - center(b[1])).forEach(([id], row) =>
      positions.set(id, { x, y: top + row * rowStep }));
  });

  return { width, height, positions, paths: paths.map(({ edge, stops }) => {
    const points = stops.map((id) => positions.get(id)!);
    const path = points.slice(1).map((end, index) => {
      const start = points[index];
      const x = start.x + cardWidth;
      const y = start.y + cardHeight / 2;
      const nextY = end.y + cardHeight / 2;
      const middle = x + columnGap / 2;
      return `M${x} ${y} C${middle} ${y} ${middle} ${nextY} ${end.x} ${nextY}${
        index < points.length - 2 ? ` H${end.x + cardWidth}` : ""}`;
    }).join(" ");
    return { edge, path };
  }) };
}

type Camera = { x: number; y: number; scale: number };

function GraphCanvas({ graph, select, focus, milestones }: { graph: ProgressionGraph; select: SelectEntry;
  focus: (id: string) => void; milestones: Map<string, ProgressionMilestone> }) {
  const editAnywhere = useContext(EditAnywhereContext);
  const layout = useMemo(() => layoutProgression(graph), [graph]);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; x: number; y: number } | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  const [highlight, setHighlight] = useState<string>();
  const [camera, setCamera] = useState<Camera>({ scale: 1, x: 0, y: 0 });

  function fit(keepReadable = false) {
    const element = viewport.current;
    if (!element || !element.clientWidth || !element.clientHeight) return;
    const scale = Math.max(keepReadable ? 0.55 : 0, Math.min(1, element.clientWidth / layout.width, element.clientHeight / layout.height));
    const target = graph.focus ? layout.positions.get(graph.focus) : undefined;
    setCamera({
      scale, x: layout.width * scale <= element.clientWidth || !target ? (element.clientWidth - layout.width * scale) / 2
        : element.clientWidth / 2 - (target.x + cardWidth / 2) * scale,
      y: layout.height * scale <= element.clientHeight || !target ? (element.clientHeight - layout.height * scale) / 2
        : element.clientHeight / 2 - (target.y + cardHeight / 2) * scale,
    });
  }

  function zoom(factor: number, point?: { x: number; y: number }, absolute = false) {
    const element = viewport.current;
    if (!element) return;
    const { x, y } = point ?? { x: element.clientWidth / 2, y: element.clientHeight / 2 };
    setCamera((previous) => {
      const scale = Math.max(Math.min(previous.scale, 0.15), Math.min(2, absolute ? factor : previous.scale * factor));
      const ratio = scale / previous.scale;
      return { scale, x: x - (x - previous.x) * ratio, y: y - (y - previous.y) * ratio };
    });
  }

  useEffect(() => {
    fit(true);
  }, [layout]);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const bounds = element!.getBoundingClientRect();
      const step = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 160 : 1;
      zoom(Math.exp(-Math.max(-160, Math.min(160, event.deltaY * step)) * 0.003),
        { x: event.clientX - bounds.left, y: event.clientY - bounds.top });
    }
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);

  return <>
    <div className="graph-viewport" ref={viewport} data-dragging={dragging}
      tabIndex={0} role="region" aria-label="Progression graph. Drag or use arrow keys to pan."
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        const offset = { ArrowLeft: [48, 0], ArrowRight: [-48, 0], ArrowUp: [0, 48], ArrowDown: [0, -48] }[event.key];
        if (!offset) return;
        event.preventDefault();
        setCamera((current) => ({ ...current, x: current.x + offset[0], y: current.y + offset[1] }));
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current || (event.target as Element).closest("button")) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
        setHighlight(undefined);
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const previous = drag.current;
        if (previous?.pointerId !== event.pointerId) return;
        const dx = event.clientX - previous.x;
        const dy = event.clientY - previous.y;
        drag.current = { ...previous, x: event.clientX, y: event.clientY };
        setCamera((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        drag.current = undefined;
        setDragging(false);
      }}
      onPointerLeave={() => setHighlight(undefined)}>
      <div className="graph-canvas" style={{ width: layout.width, height: layout.height,
        transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})` }}>
        <svg aria-hidden="true" width={layout.width} height={layout.height}>
          {layout.paths.map(({ edge, path }) => <path key={JSON.stringify([edge.from, edge.to])} d={path}
            data-highlight={highlight ? edge.from === highlight || edge.to === highlight ? "connected" : "dim" : undefined} />)}
        </svg>
        {graph.nodes.map((node) => {
          const { item } = node;
          const { x, y } = layout.positions.get(item.id)!;
          const milestone = milestones.get(item.id);
          return <button key={item.id} type="button" className="graph-node" aria-current={graph.focus === item.id}
            style={{ left: x, top: y, width: cardWidth, height: cardHeight }}
            title={`${item.name} (${item.id})\nClick to focus. Shift-click to open the item.`}
            onContextMenu={(event) => editAnywhere?.openItemMenu(event, item.id)}
            onMouseEnter={() => setHighlight(item.id)} onMouseLeave={() => setHighlight(undefined)}
            onFocus={() => setHighlight(item.id)} onBlur={() => setHighlight(undefined)}
            onClick={(event) => event.shiftKey ? select("items", item.id) : focus(item.id)}>
            <ProgressionIcon item={item} />
            <span className="graph-node-copy">
              <strong>{item.name}</strong>
              {milestone && <small title={milestone.tierName}>{milestone.stage ?? milestone.tierName}</small>}
              <span className="graph-node-meta">
                {node.workstation && <span title={node.workstation}>{node.workstation}</span>}
                {node.alternateRecipeCount > 0 && <span title={`${node.alternateRecipeCount} alternate recipes`}>+{node.alternateRecipeCount} alt</span>}
                {node.bypassRecipes.length > 0 && <span title={node.bypassRecipes.join(", ")}>Bypass</span>}
                {node.unobtainable && <span className="graph-issue">Unobtainable</span>}
              </span>
            </span>
          </button>;
        })}
      </div>
    </div>
    <div className="graph-zoom" role="group" aria-label="Zoom">
      <button type="button" aria-label="Zoom out" onClick={() => zoom(1 / 1.25)}>−</button>
      <button type="button" aria-label="Reset zoom to 100%" onClick={() => zoom(1, undefined, true)}>{Math.round(camera.scale * 100)}%</button>
      <button type="button" aria-label="Zoom in" onClick={() => zoom(1.25)}>+</button>
      <button type="button" onClick={() => fit()}>Fit</button>
    </div>
  </>;
}

const directions: { value: ProgressionDirection; label: string }[] = [
  { value: "requirements", label: "Requirements" }, { value: "unlocks", label: "Unlocks" }, { value: "both", label: "Both" },
];

const toolPieces = ["pickaxe", "sword", "axe", "shovel", "hoe"] as const;
const armorPieces = ["helmet", "chestplate", "leggings", "boots"] as const;

function gearIds(tier: EquipmentTierEntry) {
  return [...toolPieces.map((piece) => tier.tools[piece]), ...armorPieces.map((piece) => tier.armor[piece])]
    .filter((id): id is string => !!id);
}

const durability = ({ stats }: EquipmentTierEntry) => stats.toolDurability ?? stats.armorDurability;
const gearSorts: Record<string, (tier: EquipmentTierEntry) => number | undefined> = {
  "Power Score": (tier) => tier.powerScore,
  Stage: (tier) => -PROGRESSION_STAGES.indexOf(tier.stage),
  "Sword DMG": (tier) => tier.stats.swordDamage,
  "Total Armor": (tier) => tier.stats.totalArmor,
  "Mining Speed": (tier) => tier.stats.pickaxeSpeed,
  Durability: durability,
  "Crafting Depth": (tier) => tier.craftingDepth,
};

function BalanceBadge({ tier }: { tier: EquipmentTierEntry }) {
  return tier.balanceFlag && <span className={`gear-alert ${tier.balanceFlag}`} title={tier.balanceNote}>
    {tier.balanceFlag === "overpowered" ? "OP" : "Weak"}
  </span>;
}

function StatBar({ value, max, decimal, toughness }: {
  value?: number; max: number; decimal?: boolean; toughness?: number;
}) {
  if (value === undefined) return <td className="gear-missing"> – </td>;
  return <td><span className="gear-value">{decimal ? value.toFixed(1) : Number(value.toFixed(2))}
    {!!toughness && <small title="Armor toughness"> +{toughness}</small>}</span>
    <div className="gear-bar"><div style={{ width: Math.max(0, value / max * 100) + "%" }} /></div>
  </td>;
}

function GearView({ state, catalog, jump, obliterator, hideObliterated, toggleObliterated, canEdit }: {
  state: ProgressionState; catalog: VisualCatalog; jump: (id: string) => void; obliterator: ObliteratorState;
  hideObliterated: boolean; toggleObliterated: () => void; canEdit: boolean;
}) {
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState("Power Score");
  const [outliers, setOutliers] = useState(false);
  const [stage, setStage] = useState<ProgressionStage>();
  const { data: equipment, error } = state.equipment;
  if (error) return <p className="graph-message pack-error" role="alert">{error}</p>;
  if (!equipment) return <p className="graph-message" role="status">Loading progression…</p>;
  const { tiers } = equipment;
  const config = obliterator.summary?.config;
  const rules = (id: string) => matchObliteratorItem(id, config).blacklisted;
  const names = new Map(tiers.map((tier) => [tier.id, tier.name]));
  const query = filter.trim().toLowerCase();
  const hasFlags = tiers.some((tier) => tier.balanceFlag);
  const visible = tiers.filter((tier) => {
    if (hasFlags && outliers && !tier.balanceFlag) return false;
    const ids = gearIds(tier);
    if (hideObliterated && ids.every((id) => rules(id).length)) return false;
    return !query || [tier.name, tier.id, ...ids, ...ids.map((id) => catalog.items.get(id)?.name)]
      .some((value) => value?.toLowerCase().includes(query));
  });
  const rank = gearSorts[sort];
  const rows = visible.filter((tier) => !stage || tier.stage === stage)
    .sort((a, b) => (rank(b) ?? -Infinity) - (rank(a) ?? -Infinity) || b.powerScore - a.powerScore);
  const hasLiveStats = rows.some((tier) => tier.hasLiveStats);
  const max = (key: string) => Math.max(1, ...tiers.map((tier) => gearSorts[key](tier) ?? 0));
  const sword = max("Sword DMG"), mining = max("Mining Speed"), armor = max("Total Armor"), life = max("Durability");
  const warning = obliterator.error ?? obliterator.summary?.parseError ?? state.overview.error;
  return <>
    <div className="progression-toolbar gear-controls">
      <input type="search" aria-label="Filter gear" placeholder="Filter tiers, mods, or items..." value={filter}
        onChange={(event) => setFilter(event.target.value)} />
      <label>Sort by <select value={sort} onChange={(event) => setSort(event.target.value)}>
        {Object.keys(gearSorts).map((key) => <option key={key}>{key}</option>)}
      </select></label>
      {hasFlags && <button aria-pressed={outliers}
        onClick={() => setOutliers(!outliers)}>Outliers Only</button>}
      <button aria-pressed={hideObliterated} onClick={toggleObliterated}>Hide Obliterated</button>
      <small>{hasLiveStats ? "Auto-ranked from live Minecraft stats" : "Connect Live Bridge for real in-game stats"}</small>
    </div>
    {warning && <p className="pack-error" role="alert">{warning}</p>}
    <div className="gear-scroll">
      <div className="gear-strip">{equipment.stages.map((name) => {
        const group = visible.filter((tier) => tier.stage === name);
        const pins = state.overview.data?.milestones.filter((entry) => milestoneStage(entry) === name);
        return <section key={name}>
          <button className="gear-column" aria-pressed={stage === name} onClick={() => setStage(stage === name ? undefined : name)}>
            <strong>{name}</strong>
            {group.map((tier) => <span key={tier.id} title={tier.id}>{tier.name} <BalanceBadge tier={tier} /></span>)}
          </button>
          {pins?.map(({ itemId }) => {
            const item = catalog.items.get(itemId);
            return <button key={itemId} className="gear-pin" title={itemId} disabled={!item} onClick={() => jump(itemId)}>
              {item && <ProgressionIcon item={item} />}{item?.name ?? itemId}
            </button>;
          })}
        </section>;
      })}</div>
      <table className="gear-table">
        <thead><tr>{["Tier", "Gear Pieces", "Power", ...(hasLiveStats ? ["Sword DMG", "Mining", "Armor", "Durability"] : []), "Tier Action"]
          .map((label) => <th key={label}>{label}</th>)}</tr></thead>
        <tbody>{rows.map((tier) => {
          const ids = gearIds(tier);
          const disabled = ids.every((id) => rules(id).length);
          const pattern = disabled && ids.some((id) => rules(id).some((rule) => rule.startsWith("!")));
          const { stats } = tier;
          return <tr key={tier.id}>
            <td><strong>{tier.name}</strong> <BalanceBadge tier={tier} />
              <small>{tier.namespace} · Depth {tier.craftingDepth}{!tier.hasLiveStats && " · Estimated"}</small>
              {tier.upgradesFrom.map((id) => <small key={id}>← {names.get(id) ?? id}</small>)}
              <div className="gear-stage">
                <StageSelect label={tier.name + " stage"} stage={tier.stage} disabled={state.pending}
                  change={(value) => void state.saveEquipment(tier.id, value)} />
                {tier.stageOverridden ? <button disabled={state.pending} title={"Reset to " + tier.autoStage}
                  onClick={() => void state.saveEquipment(tier.id, null)}>Auto</button> : <span>Auto</span>}
              </div>
            </td>
            <td><div className="gear-slots">{ids.map((id) => <Slot key={id} catalog={catalog} ingredient={{ item: id }}
              status={rules(id).length ? "Obliterated" : undefined} onSelect={() => jump(id)} />)}</div></td>
            <StatBar value={tier.powerScore} max={100} />
            {hasLiveStats && <>
              <StatBar value={stats.swordDamage} max={sword} decimal />
              <StatBar value={stats.pickaxeSpeed} max={mining} decimal />
              <StatBar value={stats.totalArmor} max={armor} toughness={stats.totalToughness} />
              <StatBar value={durability(tier)} max={life} />
            </>}
            <td><button disabled={!canEdit || !config || !!obliterator.summary?.parseError || obliterator.busy || pattern}
              title={pattern ? "Edit the matching pattern in Item Obliterator." : undefined}
              onClick={() => {
                if (!config) return;
                const current = config.blacklisted_items;
                const blacklisted_items = disabled ? current.filter((id) => !ids.includes(id)) :
                  [...current, ...ids.filter((id) => !rules(id).length)];
                void obliterator.save({ blacklisted_items });
              }}>{disabled ? "Restore" : "Obliterate Tier"}</button></td>
          </tr>;
        })}</tbody>
      </table>
      {!rows.length && <p className="graph-message">No matching gear tiers.</p>}
    </div>
  </>;
}

export function Progression({ canEdit, state, catalog, select, obliterator, hideObliterated, toggleObliterated }: {
  canEdit: boolean; hideObliterated: boolean; toggleObliterated: () => void;
  state: ProgressionState; catalog: VisualCatalog; select: SelectEntry; obliterator: ObliteratorState;
}) {
  const [editItem, setEditItem] = useState<string>();
  const graph = state.data;
  const item = state.focus ? catalog.items.get(state.focus) ?? graph?.nodes.find((node) => node.item.id === graph.focus)?.item : undefined;
  const milestones = new Map(state.overview.data?.milestones.map((entry) => [entry.itemId, entry]));
  const pinned = item && milestones.get(item.id);
  function jump(id: string) {
    setEditItem(undefined);
    state.setFocus(id);
    state.setMode("Crafting Tree");
    state.setDirection("requirements");
  }

  return <div className="progression-document">
    <div className="progression-toolbar progression-modes">
      <div className="mod-segments" role="group" aria-label="Progression view">
        {progressionModes.map((mode) => <button key={mode} type="button" aria-pressed={state.mode === mode}
          onClick={() => state.setMode(mode)}>{mode}</button>)}
      </div>
      <span className="progression-storage">Stages &amp; milestones saved in .lodestone/pack-meta.json</span>
    </div>
    {state.saveError && <p className="graph-message pack-error" role="alert">{state.saveError}</p>}
    {state.mode !== "Crafting Tree" ? <GearView state={state} catalog={catalog} jump={jump} obliterator={obliterator}
      canEdit={canEdit} hideObliterated={hideObliterated} toggleObliterated={toggleObliterated} /> : <>
      <header className="progression-toolbar">
        <div className="progression-title">
          {item && <ProgressionIcon item={item} />}
          <h2>{item?.name ?? (graph?.milestones.length ? "Milestone graph" : "Progression graph")}</h2>
        </div>
        {item && <div className="pack-actions">
          <button type="button" aria-pressed={!!pinned} disabled={state.pending || !state.overview.data}
            onClick={() => pinned ? void state.save({ action: "unpin", itemId: item.id }) :
              setEditItem(editItem === item.id ? undefined : item.id)}>{pinned ? "Unpin milestone" : "Pin milestone"}</button>
          <button type="button" onClick={() => select("items", item.id)}>Open item</button>
        </div>}
        {item && editItem === item.id && <MilestoneForm key={item.id} item={item} state={state}
          milestone={pinned} close={() => setEditItem(undefined)} />}
        <div className="progression-options">
          <div className="mod-segments" role="group" aria-label="Direction">
            {directions.map(({ value, label }) => <button key={value} type="button" disabled={!item}
              aria-pressed={state.direction === value} onClick={() => state.setDirection(value)}>{label}</button>)}
          </div>
          <label>Depth <select value={state.depth} disabled={!item || state.direction === "unlocks"}
            onChange={(event) => state.setDepth(Number(event.target.value))}>
            {[2, 3, 4, 5].map((depth) => <option key={depth}>{depth}</option>)}
          </select></label>
        </div>
      </header>
      {state.error && <p className="graph-message pack-error" role="alert">{state.error}</p>}
      {!graph && !state.error && <p className="graph-message" role="status">Loading progression…</p>}
      {graph && (graph.nodes.length ? <GraphCanvas graph={graph} select={select} focus={(id) => {
        setEditItem(undefined);
        state.setFocus(id);
      }} milestones={milestones} /> : <p className="graph-message">Find an item in the Progression sidebar to view its recipes.</p>)}
      {graph?.nodes.length === 1 && graph.focus && !graph.edges.length && <p className="graph-message">
        {graph.nodes[0].unobtainable ? "No obtainable recipe path in this snapshot." : "No connections in this view."}
      </p>}
    </>}
  </div>;
}
