import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { ModAuditEntry, PackNoteEntry, ProgressionGraph } from "@lodestone/protocol";
import { getJson } from "./compare";
import { postJson } from "./api";
import { Slot, type SelectEntry, type VisualCatalog } from "./visuals";

function usePackData<T>(path: string, revision: number, version = 0) {
  const [result, setResult] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    const controller = new AbortController();
    void getJson<T>(path, controller.signal).then((data) => {
      if (!controller.signal.aborted) setResult({ data });
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setResult({ error: error.message });
    });
    return () => controller.abort();
  }, [path, revision, version]);
  return result;
}

function hue(value: string) {
  const known: Record<string, number> = { library: 265, tech: 200, qol: 145, performance: 35, worldgen: 110 };
  return known[value.toLowerCase()] ?? [...value].reduce((hash, char) => (31 * hash + char.charCodeAt(0)) % 360, 0);
}

function ModCard({ entry, onSave }: { entry: ModAuditEntry; onSave: () => void }) {
  const { mod, side, source, note, customTags, requiredBy, isLibrary, isOrphanLibrary } = entry;
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  return <article className="mod-card">
    <header>
      <span className="mod-mark" aria-hidden="true" style={{ "--tag-hue": hue(mod.id) } as CSSProperties}>{mod.name[0]?.toUpperCase()}</span>
      <div><h3>{mod.name}</h3><code>{mod.id}</code></div>
    </header>
    <div className="pack-chips">
      {side && <span>{side}</span>}
      {mod.version && <span>{mod.version}</span>}
      {source && <span>{source}</span>}
      {isLibrary && !customTags.some((tag) => tag.toLowerCase() === "library") && <span>Library</span>}
      {isOrphanLibrary && <span className="pack-warning">Orphan library</span>}
      {customTags.map((tag) => <span className="custom-tag" key={tag}
        style={{ "--tag-hue": hue(tag) } as CSSProperties}>{tag}</span>)}
    </div>
    {!!requiredBy.length && <div className="pack-chips"><small>Required by</small>
      {requiredBy.map((id) => <code key={id}>{id}</code>)}</div>}
    {note && !editing && <p className="mod-note">{note}</p>}
    {editing ? <form className="mod-note-form" onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      setBusy(true);
      setError("");
      void postJson<PackNoteEntry>("/api/notes", {
        kind: "mod", targetId: mod.id, note: fields.get("note"),
        tags: String(fields.get("tags")).split(",").map((tag) => tag.trim()).filter(Boolean),
      }).then(() => { setEditing(false); onSave(); }).catch((error: Error) => setError(error.message))
        .finally(() => setBusy(false));
    }}>
      <label>Tags, separated by commas<input name="tags" defaultValue={customTags.join(", ")} /></label>
      <label>Quick note<textarea name="note" maxLength={4000} rows={3} defaultValue={note} /></label>
      {error && <p className="pack-error" role="alert">{error}</p>}
      <div className="pack-actions">
        <button className="primary-button" disabled={busy}>Save</button>
        <button disabled={busy} type="button" onClick={() => setEditing(false)}>Cancel</button>
      </div>
    </form> : <button onClick={() => setEditing(true)}>Edit tags and note</button>}
  </article>;
}

export function ModsAudit({ revision, workspaceRevision }: { revision: number; workspaceRevision: number }) {
  const [filter, setFilter] = useState("");
  const [updates, setUpdates] = useState(0);
  const { data: entries, error } = usePackData<ModAuditEntry[]>("/api/mods/audit", revision, updates + workspaceRevision);
  const query = filter.trim().toLowerCase();
  const matches = entries?.filter(({ mod, side, source, customTags, note }) =>
    [mod.id, mod.name, mod.version, side, source, note, ...customTags].some((value) => value?.toLowerCase().includes(query)));
  const orphans = matches?.filter(({ isOrphanLibrary }) => isOrphanLibrary);
  const onSave = () => setUpdates((value) => value + 1);
  return <div className="pack-document">
    <header className="pack-heading"><h2>Mods &amp; Audit</h2>
      <input aria-label="Filter mods" placeholder="Filter mods or tags" value={filter} onChange={(event) => setFilter(event.target.value)} />
    </header>
    {error && <p role="alert" className="pack-error">{error}</p>}
    {!entries && !error && <p role="status">Loading mod audit…</p>}
    {entries && <>
      {!!orphans?.length && <section className="orphan-section">
        <h3>Orphan Libraries <span>{orphans.length}</span></h3>
        <p>These libraries have no required dependents or registry references in this snapshot.</p>
        <div className="mod-grid">{orphans.map((entry) => <ModCard key={entry.mod.id} entry={entry} onSave={onSave} />)}</div>
      </section>}
      <div className="mod-grid">{matches?.filter(({ isOrphanLibrary }) => !isOrphanLibrary)
        .map((entry) => <ModCard key={entry.mod.id} entry={entry} onSave={onSave} />)}</div>
      {!matches?.length && <p>No mods match this filter.</p>}
    </>}
  </div>;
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
