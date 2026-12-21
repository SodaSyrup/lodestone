import { useEffect, useMemo, useState } from "react";
import type { ModAuditEntry, PackNoteEntry, PakkuProject, PakkuSummary, PlatformProjectDetails, ProgressionGraph } from "@lodestone/protocol";
import { getJson } from "./compare";
import { ModIcon, ModrinthSearch, PakkuProjectActions, pakkuProjectSide, pakkuProjectType, pakkuSides, pakkuTypes,
  type PakkuControls } from "./pakku-panel";
import { WorkspaceModal } from "./workspace";
import { postJson } from "./api";
import { Slot, type SelectEntry, type VisualCatalog } from "./visuals";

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
          <span className="mod-side-pill" data-side={modSide}>{modSide}</span>
        </button>;
      })}
      {(entries || error) && otherProjects.map((project) => <article className="mod-project-row" key={project.id}>
        <div className="mod-project-title">
          <ModIcon name={project.name ?? project.id} url={projectIcon(project, icons)} size={24} />
          <strong>{project.name ?? project.id}</strong>
        </div>
        <div className="pack-chips">
          <span>{pakkuProjectType(project)}</span><span>{pakkuProjectSide(project)}</span>
          <span>{project.version ?? project.fileName ?? "Unknown version"}</span>
        </div>
        <PakkuProjectActions pakku={pakku} project={project} />
      </article>)}
      {mods && !mods.length && !otherProjects.length && <p className="pane-message">No mods or projects match this filter.</p>}
    </div>
  </>;
}

export function ProgressionSidebar({ revision, select, open }: { revision: number; select: SelectEntry; open: () => void }) {
  const { data: graph, error } = usePackData<ProgressionGraph>("/api/progression", revision);
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const tiers = useMemo(() => {
    const groups = new Map<number, ProgressionGraph["nodes"]>();
    for (const node of graph?.nodes ?? []) {
      const tier = node.depth ?? Infinity;
      const nodes = groups.get(tier) ?? [];
      nodes.push(node);
      groups.set(tier, nodes);
    }
    return [...groups].sort(([a], [b]) => a - b);
  }, [graph]);
  const groups = tiers.map(([tier, nodes]) => ({
    tier, nodes: nodes.filter(({ item }) => item.id.toLowerCase().includes(query) || item.name.toLowerCase().includes(query)),
  })).filter(({ nodes }) => nodes.length);
  return <>
    <div className="sidebar-controls">
      <input type="search" aria-label="Filter progression items" placeholder="Filter items" value={filter}
        onChange={(event) => setFilter(event.target.value)} />
      {graph && <div className="pack-chips">
        <span>{tiers.filter(([tier]) => tier !== Infinity).length} tiers</span>
        <span>{graph.nodes.filter(({ bypassRecipes }) => bypassRecipes.length).length} items with bypasses</span>
        <span>{graph.nodes.filter(({ unobtainable }) => unobtainable).length} unobtainable</span>
      </div>}
      <button disabled={!graph} onClick={open}>Open Progression Graph</button>
    </div>
    <div className="sidebar-scroll">
      {error && <p className="pane-message pack-error" role="alert">{error}</p>}
      {!graph && !error && <p className="pane-message" role="status">Loading progression…</p>}
      {graph && !groups.length && <p className="pane-message">No items match this filter.</p>}
      {groups.map(({ tier, nodes }) => <details className="sidebar-group" key={tier} open={query ? true : undefined}>
        <summary>{tier === Infinity ? "Unobtainable" : `Tier ${tier}`} <span className="tree-count">{nodes.length}</span></summary>
        {nodes.map(({ item, bypassRecipes, deadEnd, unobtainable }) => <button className="sidebar-row stacked"
          key={item.id} title={item.id} onClick={() => select("items", item.id)}>
          <span>{item.name}</span>
          {(bypassRecipes.length > 0 || deadEnd || unobtainable) && <span className="pack-chips">
            {bypassRecipes.length > 0 && <span className="pack-warning" title={bypassRecipes.join(", ")}>Bypass</span>}
            {deadEnd && <span className="pack-warning">Dead end</span>}
            {unobtainable && <span className="pack-warning">Unobtainable</span>}
          </span>}
        </button>)}
      </details>)}
    </div>
  </>;
}

const columnWidth = 246;
const cardWidth = 202;
const rowHeight = 120;
const pageSize = 120;

export function Progression({ revision, catalog, select }: {
  revision: number; catalog: VisualCatalog; select: SelectEntry;
}) {
  const { data: graph, error } = usePackData<ProgressionGraph>("/api/progression", revision);
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  const matches = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return graph?.nodes.filter(({ item }) => item.id.includes(query) || item.name.toLowerCase().includes(query)) ?? [];
  }, [graph, filter]);
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const currentPage = Math.min(page, pages - 1);
  const layout = useMemo(() => {
    const columns = [...new Set(matches.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
      .map(({ depth }) => depth ?? Infinity))].sort((a, b) => a - b);
    const rows = new Map<number, number>();
    const positions = new Map<string, { x: number; y: number }>();
    const nodes = matches.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map((node) => {
      const tier = node.depth ?? Infinity;
      const row = rows.get(tier) ?? 0;
      const x = columns.indexOf(tier) * columnWidth + 18;
      const y = row * rowHeight + 44;
      rows.set(tier, row + 1);
      positions.set(node.item.id, { x, y });
      return { node, x, y };
    });
    return { columns, nodes, positions, height: 48 + Math.max(0, ...rows.values()) * rowHeight };
  }, [matches, currentPage]);
  const lines = useMemo(() => {
    const drawn = new Set<string>();
    return graph?.edges.flatMap((edge) => {
      const from = layout.positions.get(edge.from);
      const to = layout.positions.get(edge.to);
      const key = edge.from + ">" + edge.to;
      if (!from || !to || from.x >= to.x || drawn.has(key)) return [];
      drawn.add(key);
      const start = from.x + cardWidth;
      const end = to.x;
      const mid = (start + end) / 2;
      const y1 = from.y + 32;
      const y2 = to.y + 32;
      return [{ key, path: `M${start} ${y1} C${mid} ${y1} ${mid} ${y2} ${end} ${y2}`, alternative: edge.alternative }];
    });
  }, [graph, layout]);
  return <div className="pack-document progression-document">
    <header className="pack-heading"><h2>Progression</h2>
      <input aria-label="Filter progression items" placeholder="Filter items" value={filter} onChange={(event) => {
        setFilter(event.target.value);
        setPage(0);
      }} />
    </header>
    {error && <p className="pack-error" role="alert">{error}</p>}
    {!graph && !error && <p role="status">Loading progression…</p>}
    {graph && <>
      <p className="graph-caption">Tier 0 contains items with no recipe in this snapshot.</p>
      {pages > 1 && <div className="pack-actions graph-pages">
        <button disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>Previous</button>
        <span>Page {currentPage + 1} of {pages}</span>
        <button disabled={currentPage + 1 === pages} onClick={() => setPage(currentPage + 1)}>Next</button>
      </div>}
      {!matches.length && <p>No items match this filter.</p>}
      {!!matches.length && <div className="graph-scroll">
        <div className="graph-canvas" style={{ width: layout.columns.length * columnWidth, height: layout.height }}>
          <svg aria-hidden="true" width="100%" height="100%">
            {lines?.map(({ key, path, alternative }) => <path key={key} d={path} className={alternative ? "alternate-edge" : undefined} />)}
          </svg>
          {layout.columns.map((tier, index) => <h3 key={tier} style={{ left: 18 + index * columnWidth }}>
            {tier === Infinity ? "Unobtainable" : "Tier " + tier}
          </h3>)}
          {layout.nodes.map(({ node, x, y }) => <button key={node.item.id} type="button" className="graph-node"
            style={{ left: x, top: y, width: cardWidth }} title={node.item.id}
            onClick={() => select("items", node.item.id)}>
            <span className="graph-item"><Slot item={node.item} catalog={catalog} decorative /><strong>{node.item.name}</strong></span>
            <span className="pack-chips">
              {node.workstations.slice(0, 2).map((station) => <span key={station} title={station}>{station}</span>)}
              {node.workstations.length > 2 && <span title={node.workstations.slice(2).join(", ")}>+{node.workstations.length - 2}</span>}
              {!!node.bypassRecipes.length && <span className="pack-warning" title={node.bypassRecipes.join(", ")}>Bypass</span>}
              {node.deadEnd && <span className="pack-warning" title="No reachable recipe uses this item.">Dead end</span>}
              {node.unobtainable && <span className="pack-warning">Unobtainable</span>}
            </span>
          </button>)}
        </div>
      </div>}
    </>}
  </div>;
}
