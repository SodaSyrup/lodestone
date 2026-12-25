import { useEffect, useState } from "react";
import type { RecipeEntry, Snapshot, SnapshotMetadata, VersionDiff } from "@lodestone/protocol";
import { makeCatalog, RecipeCard, Slot, type KubeJsAction, type SelectEntry, type VisualCatalog } from "./visuals";

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
  if (!response.ok) {
    const result = await response.json().catch(() => undefined);
    throw new Error(result?.error ?? `Request failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

export const snapshotLabel = (snapshot: SnapshotMetadata) => snapshot.versionLabel ?? snapshot.id;

export type Comparison = { baseId: string; targetId: string; view: "diff" | "changelog" };

export function CompareSidebar({ snapshots, activeId, revision, open }: {
  snapshots: SnapshotMetadata[]; activeId?: string; revision: number; open: (comparison: Comparison) => void;
}) {
  const [base, setBase] = useState("");
  const [target, setTarget] = useState("");
  const parentId = snapshots.find(({ id }) => id === activeId)?.parentSnapshotId;
  const parent = snapshots.find(({ id }) => id === parentId);
  const baseId = snapshots.find(({ id }) => id === base)?.id
    ?? parent?.id
    ?? snapshots.find(({ versionLabel }) => versionLabel === "0.13.0")?.id
    ?? snapshots.find(({ frozen }) => frozen)?.id ?? snapshots[0]?.id ?? "";
  const targetId = snapshots.find(({ id }) => id === target)?.id
    ?? (parent ? activeId : undefined)
    ?? snapshots.find(({ versionLabel }) => versionLabel === "0.14.0-dev")?.id
    ?? activeId ?? snapshots[0]?.id ?? "";
  const [result, setResult] = useState<{ key: string; diff?: VersionDiff; error?: string }>();
  const key = JSON.stringify([baseId, targetId, revision]);
  useEffect(() => {
    if (!baseId || !targetId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ base: baseId, target: targetId });
    void getJson<VersionDiff>(`/api/diff?${params}`, controller.signal).then((diff) => {
      if (!controller.signal.aborted) setResult({ key, diff });
    }).catch((failure: Error) => {
      if (!controller.signal.aborted) setResult({ key, error: failure.message });
    });
    return () => controller.abort();
  }, [baseId, targetId, key]);
  const current = result?.key === key ? result : undefined;
  const diff = current?.diff;
  const groups = diff && [
    ["Mods", changeRows(diff.mods, (mod) => mod.name)],
    ["Items", changeRows(diff.items, (item) => item.name)],
    ["Recipes", changeRows(diff.recipes, (recipe) => recipe.id)],
    ["Tags", changeRows(diff.tags, (tag) => `#${tag.id} · ${tag.registry}`)],
    ["Configs", diff.configs.changed.map(({ file, key }) => ({ label: `${file} / ${key}`, change: "Changed" }))],
  ] as const;

  return <>
    <div className="sidebar-controls">
      <label>Base <select value={baseId} onChange={(event) => setBase(event.target.value)} disabled={!snapshots.length}>
        {!snapshots.some(({ id }) => id === baseId) && <option value={baseId}>{baseId || "No snapshots"}</option>}
        {snapshots.map((snapshot) => <option key={snapshot.id} value={snapshot.id}>{snapshotLabel(snapshot)}</option>)}
      </select></label>
      <label>Target <select value={targetId} onChange={(event) => setTarget(event.target.value)} disabled={!snapshots.length}>
        {!snapshots.some(({ id }) => id === targetId) && <option value={targetId}>{targetId || "No snapshots"}</option>}
        {snapshots.map((snapshot) => <option key={snapshot.id} value={snapshot.id}>{snapshotLabel(snapshot)}</option>)}
      </select></label>
      <div className="pack-actions compare-actions">
        <button disabled={!diff} onClick={() => open({ baseId, targetId, view: "diff" })}>Full compare</button>
        <button disabled={!diff} onClick={() => open({ baseId, targetId, view: "changelog" })} title="Markdown changelog">Changelog</button>
      </div>
    </div>
    <div className="sidebar-scroll">
      {current?.error && <p className="pane-message" role="alert">{current.error}</p>}
      {!current && <p className="pane-message" role="status">{baseId && targetId ? "Loading comparison…" : "No snapshots available."}</p>}
      {groups?.map(([label, rows]) => <details className="sidebar-group" key={label}>
        <summary>{label} <span className="tree-count">{rows.length.toLocaleString("en-US")}</span></summary>
        {rows.map(({ label, change }, index) => <div className="sidebar-row" key={index} title={label}>
          <span>{label}</span><small className={change.toLowerCase()}>{change}</small>
        </div>)}
        {!rows.length && <p className="pane-message">No changes.</p>}
      </details>)}
    </div>
  </>;
}

function changeRows<T>(group: { added: T[]; removed: T[]; changed: { after: T }[] }, label: (entry: T) => string) {
  return [
    ...group.added.map((entry) => ({ label: label(entry), change: "Added" })),
    ...group.removed.map((entry) => ({ label: label(entry), change: "Removed" })),
    ...group.changed.map(({ after }) => ({ label: label(after), change: "Changed" })),
  ];
}

export function Compare({ baseId, targetId, view: initialView, revision, onSelect, onEditRecipe, onKubeJsAction }: Comparison & {
  revision: number;
  onEditRecipe: (recipe: RecipeEntry) => void;
  onKubeJsAction?: KubeJsAction;
  onSelect: (snapshotId: string, ...entry: Parameters<SelectEntry>) => void;
}) {
  const [data, setData] = useState<{ diff: VersionDiff; base: VisualCatalog; target: VisualCatalog }>();
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [view, setView] = useState(initialView);

  useEffect(() => {
    if (!baseId || !targetId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ base: baseId, target: targetId });
    const loadCatalog = (id: string) => getJson<Pick<Snapshot, "items" | "tags">>(
      `/api/catalog?${new URLSearchParams({ id })}`, controller.signal,
    );
    void Promise.all([
      getJson<VersionDiff>(`/api/diff?${params}`, controller.signal), loadCatalog(baseId), loadCatalog(targetId),
    ]).then(([diff, base, target]) => {
      if (!controller.signal.aborted) {
        setData({ diff, base: makeCatalog(base), target: makeCatalog(target) });
        setError("");
      }
    }).catch(() => {
      if (!controller.signal.aborted) setError("Could not compare snapshots.");
    });
    return () => controller.abort();
  }, [baseId, targetId, revision]);

  const oldEntry: SelectEntry = (kind, id, registry) => onSelect(baseId, kind, id, registry);
  const newEntry: SelectEntry = (kind, id, registry) => onSelect(targetId, kind, id, registry);
  const current = data?.diff.base.id === baseId && data.diff.target.id === targetId ? data : undefined;
  const diff = current?.diff;
  return <section className="compare detail" aria-label="Compare versions">
    <div className="compare-heading">
      <h2>Compare Versions</h2>
      {diff && <span>{snapshotLabel(diff.base)} → {snapshotLabel(diff.target)}</span>}
    </div>
    <div className="pills compare-modes" aria-label="Comparison view">
      <button aria-pressed={view === "diff"} onClick={() => setView("diff")}>Visual Diff</button>
      <button aria-pressed={view === "changelog"} onClick={() => setView("changelog")}>Markdown Changelog</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {!diff && !error && <p role="status">Loading comparison…</p>}
    {diff && current && view === "diff" && <>
      <section>
        <h3>Mods</h3>
        <ul className="version-changes">
          {diff.mods.added.map((mod) => <li key={mod.id}><span className="change-badge added">Added</span>
            <strong>{mod.name}</strong> <code>{mod.version ?? "Unknown version"}</code></li>)}
          {diff.mods.removed.map((mod) => <li key={mod.id}><span className="change-badge removed">Removed</span>
            <strong>{mod.name}</strong> <code>{mod.version ?? "Unknown version"}</code></li>)}
          {diff.mods.changed.map(({ id, before, after }) => <li key={id}><span className="change-badge">Updated</span>
            <strong>{after.name}</strong> <code>{before.version ?? "Unknown"} → {after.version ?? "Unknown"}</code></li>)}
        </ul>
        {!diff.mods.added.length && !diff.mods.removed.length && !diff.mods.changed.length && <p>No mod changes.</p>}
      </section>
      <section>
        <h3>Configs</h3>
        <ul className="version-changes">
          {diff.configs.changed.map(({ file, key, modId, before, after }) => <li key={JSON.stringify([file, key, modId])}>
            <strong>{modId}</strong> <code>{file} / {key}</code> <code>{JSON.stringify(before)} → {JSON.stringify(after)}</code>
          </li>)}
        </ul>
        {!diff.configs.changed.length && <p>No config changes.</p>}
      </section>
      <section>
        <h3>Items</h3>
        <div className="diff-columns">
          <div className="diff-group removed"><h4>Removed <small>{diff.items.removed.length.toLocaleString("en-US")}</small></h4>
            <div className="slot-list">{diff.items.removed.map((item) =>
              <Slot key={item.id} item={item} catalog={current.base} onSelect={oldEntry} />)}</div>
          </div>
          <div className="diff-group added"><h4>Added <small>{diff.items.added.length.toLocaleString("en-US")}</small></h4>
            <div className="slot-list">{diff.items.added.map((item) =>
              <Slot key={item.id} item={item} catalog={current.target} onSelect={newEntry} />)}</div>
          </div>
        </div>
        {diff.items.changed.map(({ before, after }) => <div className="diff-item" key={before.id}>
          <Slot item={before} catalog={current.base} onSelect={oldEntry} />
          <span>→</span>
          <Slot item={after} catalog={current.target} onSelect={newEntry} />
          <div>{after.name}<small>Stack size {before.maxStackSize} → {after.maxStackSize}</small></div>
        </div>)}
      </section>
      <section>
        <h3>Recipes</h3>
        <div className="diff-columns diff-labels"><h4>{snapshotLabel(diff.base)}</h4><h4>{snapshotLabel(diff.target)}</h4></div>
        {[...diff.recipes.changed, ...diff.recipes.removed.map((before) => ({ before, after: undefined })),
          ...diff.recipes.added.map((after) => ({ before: undefined, after }))].map(({ before, after }) =>
          <div className="diff-columns" key={before?.id ?? after?.id}>
            {before ? <RecipeCard recipe={before} catalog={current.base} onSelect={oldEntry}
              onOpen={() => oldEntry("recipes", before.id)} onEditRecipe={onEditRecipe} onKubeJsAction={onKubeJsAction} /> : <p className="empty-diff">No recipe</p>}
            {after ? <RecipeCard recipe={after} catalog={current.target} onSelect={newEntry}
              onOpen={() => newEntry("recipes", after.id)} onEditRecipe={onEditRecipe} onKubeJsAction={onKubeJsAction} /> : <p className="empty-diff">No recipe</p>}
          </div>)}
        {!diff.recipes.changed.length && !diff.recipes.added.length && !diff.recipes.removed.length && <p>No recipe changes.</p>}
      </section>
      <section>
        <h3>Tags</h3>
        <div className="diff-columns">
          <div className="diff-group removed"><h4>Removed <small>{diff.tags.removed.length.toLocaleString("en-US")}</small></h4>
            {diff.tags.removed.map(({ id, registry }) => <button key={`${id}|${registry}`} onClick={() => oldEntry("tags", id, registry)}>#{id}<small>{registry}</small></button>)}
          </div>
          <div className="diff-group added"><h4>Added <small>{diff.tags.added.length.toLocaleString("en-US")}</small></h4>
            {diff.tags.added.map(({ id, registry }) => <button key={`${id}|${registry}`} onClick={() => newEntry("tags", id, registry)}>#{id}<small>{registry}</small></button>)}
          </div>
        </div>
        {diff.tags.changed.map(({ before, after }) => <div className="tag-diff" key={`${before.id}|${before.registry}`}>
          <strong>#{before.id}</strong>
          <small>{before.registry}</small>
          <div className="slot-list">
            {before.entries.filter((id) => !after.entries.includes(id)).map((id) =>
              <span className="removed" key={id}>− {before.registry === "minecraft:item" ? <Slot ingredient={{ item: id }} catalog={current.base} onSelect={oldEntry} /> : <code>{id}</code>}</span>)}
            {after.entries.filter((id) => !before.entries.includes(id)).map((id) =>
              <span className="added" key={id}>+ {after.registry === "minecraft:item" ? <Slot ingredient={{ item: id }} catalog={current.target} onSelect={newEntry} /> : <code>{id}</code>}</span>)}
          </div>
        </div>)}
      </section>
    </>}
    {diff && view === "changelog" && <section>
        <div className="drawer-header">
          <h3>Changelog Draft</h3>
          <button onClick={async () => {
            try {
              await navigator.clipboard.writeText(diff.changelog);
              setCopyStatus("Copied.");
            } catch {
              setCopyStatus("Select the draft to copy it.");
            }
          }}>Copy Markdown</button>
        </div>
        {copyStatus && <p role="status">{copyStatus}</p>}
        <textarea readOnly aria-label="Markdown changelog draft" value={diff.changelog} rows={10} />
      </section>}
  </section>;
}
