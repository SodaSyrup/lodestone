import { useEffect, useState } from "react";
import type { HandbookConfig, HandbookEntry, HandbookEntryData, HandbookRequirement, HandbookSummary, Snapshot } from "@lodestone/protocol";
import { postJson } from "./api";
import { getJson } from "./compare";
import { Slot, type VisualCatalog } from "./visuals";

const format = (data: HandbookEntryData) => JSON.stringify(data, null, 2);
const blank = { category: "", title: "", description: "" };

function parse(text: string): HandbookEntryData {
  const data = JSON.parse(text);
  if (!data || ["category", "title", "description"].some(key => typeof data[key] !== "string") ||
      ["subcategory", "incompleteDescription", "advancement"].some(key => data[key] !== undefined && typeof data[key] !== "string") ||
      (data.entry !== undefined && typeof data.entry?.id !== "string") ||
      (data.requirements !== undefined && (!Array.isArray(data.requirements) || data.requirements.some((r: HandbookRequirement) =>
        typeof r?.type !== "string" || typeof r.id !== "string" ||
        (r.amount !== undefined && typeof r.amount !== "number") || (r.mode !== undefined && typeof r.mode !== "string") ||
        (r.displayName !== undefined && typeof r.displayName !== "string"))))) {
    throw new Error("Check the entry fields and requirements.");
  }
  return data;
}

export function useHandbook(workspaceRevision: string, revision: number) {
  const [summary, setSummary] = useState<HandbookSummary>();
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<{ entry?: HandbookEntry; id: string; text: string }>();
  const [json, setJson] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const entries = summary?.entries ?? [];
  const dirty = !!draft && (!draft.entry || draft.text !== format(draft.entry.data));

  useEffect(() => {
    setSummary(undefined);
    setDraft(undefined);
    setError("");
  }, [workspaceRevision]);

  useEffect(() => {
    const controller = new AbortController();
    getJson<HandbookSummary>("/api/handbook", controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setSummary(result);
      setDraft(current => {
        if (!current?.entry || current.text !== format(current.entry.data)) return current;
        const entry = result.entries.find(e => e.id === current.id);
        return entry && { entry, id: entry.id, text: format(entry.data) };
      });
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [workspaceRevision, revision, refresh]);

  function select(entry?: HandbookEntry, create = false) {
    if (busy || (dirty && !window.confirm("Discard unsaved handbook changes?"))) return false;
    setError("");
    setConfirm(false);
    setJson(false);
    setDraft(create ? { id: (summary?.defaultTarget?.namespace ?? "kubejs") + ":",
      text: format({ ...blank, category: draft?.entry?.data.category ?? entries[0]?.data.category ?? "" }) }
      : entry && { entry, id: entry.id, text: format(entry.data) });
    return true;
  }

  async function write(action: "config" | "entry" | "entry/delete", config?: HandbookConfig) {
    setBusy(true);
    setError("");
    try {
      const url = "/api/handbook/" + action;
      if (config) {
        setSummary(await postJson<HandbookSummary>(url, config));
      } else if (draft) {
        const { relativePath, rootKind } = draft.entry ?? {};
        const [namespace, ...path] = draft.id.split(":");
        const remove = action === "entry/delete";
        const result = await postJson<HandbookEntry & { reloadError?: string }>(url, remove ? { relativePath, rootKind }
          : { relativePath, rootKind, namespace, entryPath: path.join(":"), data: parse(draft.text) });
        const entry = remove ? entries.find(e => e.id !== draft.id) : result;
        setDraft(entry && { entry, id: entry.id, text: format(entry.data) });
        setConfirm(false);
        if (result.reloadError) setError(result.reloadError);
      }
      setRefresh(n => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return { summary, entries, draft, setDraft, select, dirty, busy, error, setError, write, json, setJson, confirm, setConfirm };
}

type Book = ReturnType<typeof useHandbook>;
type Props = { book: Book; open: (entry?: HandbookEntry, create?: boolean) => void };

function groups(entries: HandbookEntry[], field: "category" | "subcategory") {
  const map = new Map<string, HandbookEntry[]>();
  for (const entry of entries) {
    const key = entry.data[field] ?? "";
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(entry);
  }
  return [...map];
}

export function HandbookSidebar({ book, open }: Props) {
  const [filter, setFilter] = useState("");
  const { entries, summary, busy, draft } = book;
  const filtered = entries.filter(({ id, data }) => [id, data.category, data.subcategory, data.title]
    .some(value => value?.toLowerCase().includes(filter.toLowerCase())));
  return <div className="handbook-sidebar">
    <div className="handbook-actions">
      <button disabled={!summary?.defaultTarget || busy} onClick={() => open(undefined, true)}>+ New Entry</button>
      <button onClick={() => open()}>Open Book</button>
    </div>
    <input placeholder="Filter entries or categories..." value={filter} onChange={e => setFilter(e.target.value)} />
    <div className="handbook-tree">
      {groups(filtered, "category").map(([category, list]) => <details key={category} open>
        <summary>{category} ({list.length})</summary>
        {groups(list, "subcategory").map(([sub, rows]) => {
          const links = rows.map(entry => <button key={entry.id} title={entry.id} aria-pressed={draft?.id === entry.id}
            onClick={() => open(entry)}>{entry.data.title}</button>);
          return sub ? <details key={sub} open><summary>{sub} ({rows.length})</summary>{links}</details> : links;
        })}
      </details>)}
      {summary && !filtered.length && <p>No matching entries.</p>}
    </div>
    {book.error && <p role="alert">{book.error}</p>}
    {summary && <fieldset disabled={busy || !summary.defaultTarget}>
      <legend>Mod Config</legend>
      {(["loadDefaultEntries", "hideLockedCategories"] as const).map(key => <label key={key}>
        <input type="checkbox" role="switch" checked={summary.config[key]}
          onChange={e => book.write("config", { ...summary.config, [key]: e.target.checked })} />
        {key === "loadDefaultEntries" ? "Load default entries" : "Hide locked categories"}
      </label>)}
      <small>Changes require a restart.</small>
    </fieldset>}
  </div>;
}

function requirements(data: HandbookEntryData) {
  const rows: HandbookRequirement[] = [];
  if (data.advancement) rows.push({ type: "advancement", id: data.advancement, mode: "lock" });
  if (data.entry) rows.push({ type: "entry", id: data.entry.id, mode: "lock" });
  return rows.concat(data.requirements ?? []);
}

function withRequirements(data: HandbookEntryData, rows: HandbookRequirement[]) {
  const { advancement, entry, requirements, ...rest } = data;
  const [first] = rows;
  if (!first) return rest;
  if (rows.length === 1 && first.mode !== "goal" && !first.displayName && first.amount === undefined) {
    if (first.type === "advancement" && first.id) return { ...rest, advancement: first.id };
    if (first.type === "entry") return { ...rest, entry: { id: first.id } };
  }
  return { ...rest, requirements: rows };
}

const itemType = (type: string) => ["item", "mine", "craft"].includes(type);

function RequirementRow({ row, index, book, snapshot, change, remove }: {
  row: HandbookRequirement; index: number; book: Book; snapshot?: Snapshot;
  change: (row: HandbookRequirement) => void; remove: () => void;
}) {
  const { type, id } = row;
  const list = "handbook-ids-" + index;
  const ids = type === "entry" ? book.entries.map(e => e.id) : type === "advancement" ? book.summary?.advancements
    : type === "structure" ? snapshot?.worldgen?.structures : snapshot?.items.map(i => i.id);
  return <div className="handbook-requirement">
    <select aria-label="Type" value={type} onChange={e => change({ type: e.target.value as HandbookRequirement["type"], mode: row.mode, id: "" })}>
      {["advancement", "item", "structure", "entry", "mine", "craft"].map(t => <option key={t}>{t}</option>)}
    </select>
    <select aria-label="Mode" value={row.mode ?? "lock"} onChange={e => change({ ...row, mode: e.target.value as HandbookRequirement["mode"] })}>
      <option>lock</option><option>goal</option>
    </select>
    <input aria-label="Requirement ID" list={list} placeholder="namespace:path" value={id} onChange={e => change({ ...row, id: e.target.value })} />
    <datalist id={list}>{ids?.filter(value => value.includes(id)).slice(0, 100).map(value => <option key={value} value={value} />)}</datalist>
    {itemType(type) && <input aria-label="Amount" type="number" min="1" value={row.amount ?? ""} placeholder="1"
      onChange={e => change({ ...row, amount: e.target.value ? Number(e.target.value) : undefined })} />}
    <input aria-label="Display name" placeholder="Display name" value={row.displayName ?? ""}
      onChange={e => change({ ...row, displayName: e.target.value || undefined })} />
    <button aria-label="Remove requirement" onClick={remove}>×</button>
  </div>;
}

export function HandbookBookEditor({ book, open, snapshot, catalog }: Props & { snapshot?: Snapshot; catalog: VisualCatalog }) {
  const [textureMissing, setTextureMissing] = useState(false);
  const [incomplete, setIncomplete] = useState(false);
  const { draft, entries, summary, busy, dirty, json, confirm } = book;
  if (!draft) return <div className="handbook-editor">
    <p>{book.error || (!summary ? "Loading handbook..." : "Select or create a handbook entry.")}</p>
    <button disabled={!summary?.defaultTarget} onClick={() => open(undefined, true)}>+ New Entry</button>
    {entries[0] && <button onClick={() => open(entries[0])}>Open first entry</button>}
  </div>;
  const data: HandbookEntryData = json ? draft.entry?.data ?? blank : JSON.parse(draft.text);
  const update = (patch: Partial<HandbookEntryData>) => book.setDraft({ ...draft, text: format({ ...data, ...patch }) });
  const rows = requirements(data);
  const setRows = (next: HandbookRequirement[]) => book.setDraft({ ...draft, text: format(withRequirements(data, next)) });
  const categories = groups(entries, "category");
  const list = entries.filter(e => e.data.category === data.category);
  const position = entries.findIndex(e => e.id === draft.entry?.id);
  const subcategory = <input aria-label="Subcategory" placeholder="Subcategory" value={data.subcategory ?? ""}
    onChange={e => update({ subcategory: e.target.value || undefined })} />;
  return <div className="handbook-editor">
    <div className="handbook-body" inert={busy}>
      <div className="handbook-actions">
        {categories.map(([name, group]) => <button disabled={busy} key={name} className="handbook-pill" aria-pressed={name === data.category}
          onClick={() => open(group[0])}>{name}</button>)}
      </div>
      <div className="handbook-actions">
        <button disabled={busy || json} aria-pressed={incomplete} onClick={() => setIncomplete(!incomplete)}>
          {incomplete ? "Incomplete" : "Complete"} Preview</button>
        <button disabled={busy} aria-pressed={!json} onClick={() => {
          try { parse(draft.text); book.setJson(false); book.setError(""); }
          catch (e) { book.setError((e as Error).message); }
        }}>Visual</button>
        <button disabled={busy} aria-pressed={json} onClick={() => book.setJson(true)}>JSON</button>
        <button disabled={busy} onClick={() => open(undefined, true)}>+ New Entry</button>
        <button className="primary-button" disabled={busy || !dirty} onClick={() => book.write("entry")}>Save{dirty && " •"}</button>
        {draft.entry && <button disabled={busy} onClick={() => confirm ? book.write("entry/delete") : book.setConfirm(true)}>
          {confirm ? "Confirm delete" : "Delete"}</button>}
        {confirm && <button disabled={busy} onClick={() => book.setConfirm(false)}>Cancel</button>}
      </div>
      {book.error && <p role="alert">{book.error}</p>}
      {json ? <textarea className="handbook-json" aria-label="Entry JSON" spellCheck={false} value={draft.text}
        onChange={e => book.setDraft({ ...draft, text: e.target.value })} /> :
        <div className="handbook-stage">
          <div className={textureMissing ? "handbook-book handbook-book-fallback" : "handbook-book"}>
            <img className="handbook-texture-bg" alt="" src="/api/texture?path=travellers_handbook:gui/journal_background"
              onError={() => setTextureMissing(true)} onLoad={() => setTextureMissing(false)} />
            <img className="handbook-texture-overlay" alt="" src="/api/texture?path=travellers_handbook:gui/journal_overlay"
              onError={e => { e.currentTarget.hidden = true; }} />
            <section className="handbook-page-left">
              <h3>{data.category || "Contents"}</h3>
              <div className="handbook-index">
                {groups(list, "subcategory").map(([sub, group]) => <div key={sub}>
                  {sub && <strong>{sub}</strong>}
                  {group.map(e => <button key={e.id} aria-current={e.id === draft.id} onClick={() => open(e)}>{e.data.title}</button>)}
                </div>)}
              </div>
              <button disabled={position <= 0} onClick={() => open(entries[position - 1])}>← Prev</button>
            </section>
            <section className="handbook-page-right">
              <input className="handbook-title" aria-label="Title" placeholder="Entry title" value={data.title} onChange={e => update({ title: e.target.value })} />
              {subcategory}
              <textarea aria-label="Description" placeholder={incomplete ? "Incomplete description" : "Description"}
                value={incomplete ? data.incompleteDescription ?? "" : data.description}
                onChange={e => update(incomplete ? { incompleteDescription: e.target.value || undefined } : { description: e.target.value })} />
              <div className="handbook-book-reqs">{rows.map((row, i) => {
                const target = row.type === "entry" && entries.find(e => e.id === row.id);
                const label = row.displayName || (target && target.data.title) || row.id;
                return <div key={i} title={row.id}>
                  {itemType(row.type) && <Slot catalog={catalog} ingredient={{ item: row.id }} decorative />}
                  <span><b>{row.mode === "goal" ? "Goal" : "Lock"}</b> {row.type} {itemType(row.type) && `×${row.amount ?? 1} `}
                    {target ? <button disabled={busy} onClick={() => open(target)}>{label}</button> : label}
                  </span>
                </div>;
              })}</div>
              <button disabled={position < 0 || position >= entries.length - 1} onClick={() => open(entries[position + 1])}>Next →</button>
            </section>
          </div>
        </div>}
      <div className="handbook-properties">
        <label>Entry ID<input readOnly={!!draft.entry} value={draft.id} onChange={e => book.setDraft({ ...draft, id: e.target.value })} /></label>
        {!json && <>
          <label>Category<input list="handbook-categories" value={data.category} onChange={e => update({ category: e.target.value })} /></label>
          <datalist id="handbook-categories">{categories.map(([name]) => <option key={name} value={name} />)}</datalist>
          <label>Subcategory{subcategory}</label>
          <label>Incomplete Description<input value={data.incompleteDescription ?? ""}
            onChange={e => update({ incompleteDescription: e.target.value || undefined })} /></label>
        </>}
      </div>
      {!json && <>
        <h3>Requirements &amp; Prerequisites</h3>
        {rows.map((row, i) => <RequirementRow key={i} row={row} index={i} book={book} snapshot={snapshot}
          change={next => setRows(rows.map((r, j) => i === j ? next : r))} remove={() => setRows(rows.filter((_, j) => i !== j))} />)}
        <button disabled={busy} onClick={() => setRows([...rows, { type: "advancement", mode: "lock", id: "" }])}>+ Add Requirement</button>
      </>}
    </div>
  </div>;
}
