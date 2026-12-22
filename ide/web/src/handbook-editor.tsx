import { fileSource, TargetPathBadge } from "./target-badge";
import { handbookClasses, handbookRequirements, parseHandbookEntry, supportsAmount, withHandbookRequirements } from "@lodestone/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import type { HandbookTriggerKind, HandbookTriggerSpec, HandbookConfig, HandbookEntry, HandbookEntryData, HandbookRequirement, HandbookRenameGroupRequest, HandbookRenameGroupResult, HandbookSummary, Snapshot } from "@lodestone/protocol";
import { makeCatalog, Slot, type VisualCatalog } from "./visuals";
import { postJson } from "./api";
import { getJson } from "./compare";

const format = (data: HandbookEntryData) => JSON.stringify(data, null, 2);
const blank = { category: "", title: "", description: "" };

type Triggers = Record<string, HandbookTriggerSpec>;
interface Draft {
  entry?: HandbookEntry;
  id: string;
  text: string;
  manualId?: boolean;
  triggers?: Triggers;
}

function uniqueId(base: string, ids: Set<string>) {
  let id = base;
  for (let n = 2; ids.has(id); n++) id = base + "_" + n;
  return id;
}

function entryId(summary: HandbookSummary | undefined, category: string, title: string) {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  const base = (summary?.defaultTarget?.namespace ?? "kubejs") + ":" + (slug(category) || "general") + "/" + (slug(title) || "new_entry");
  return uniqueId(base, new Set(summary?.entries.map(e => e.id)));
}

function parse(text: string): HandbookEntryData {
  return parseHandbookEntry(JSON.parse(text));
}

export function useHandbook(workspaceRevision: string, revision: number, separateInstance: boolean, notify: (message: string) => void) {
  const [summary, setSummary] = useState<HandbookSummary>();
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [titleEdit, setTitleEdit] = useState<{ page: "left" | "right"; original: string }>();
  const [json, setJson] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const entries = summary?.entries ?? [];
  const dirty = !!draft && (!draft.entry || !!draft.triggers || draft.text !== format(draft.entry.data));

  useEffect(() => {
    setSummary(undefined);
    setDraft(undefined);
    setTitleEdit(undefined);
    setError("");
  }, [workspaceRevision]);

  useEffect(() => {
    const controller = new AbortController();
    getJson<HandbookSummary>("/api/handbook", controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setSummary(result);
      setDraft(current => {
        if (!current?.entry || current.triggers || current.text !== format(current.entry.data)) return current;
        const entry = result.entries.find(e => e.id === current.id);
        return entry && { entry, id: entry.id, text: format(entry.data) };
      });
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [workspaceRevision, revision, refresh]);

  function select(entry?: HandbookEntry, create = false, preset?: { category?: string; subcategory?: string }) {
    if (busy || (dirty && !window.confirm("Discard unsaved handbook changes?"))) return false;
    setError("");
    setConfirm(false);
    setJson(false);
    if (create) {
      const category = preset?.category ?? "General";
      const id = entryId(summary, category, "");
      setDraft({ id, text: format({ ...blank, category, subcategory: preset?.subcategory }) });
      setTitleEdit({ page: "right", original: "" });
    } else {
      setDraft(entry && { entry, id: entry.id, text: format(entry.data) });
      setTitleEdit(undefined);
    }
    return true;
  }

  async function renameGroup(request: HandbookRenameGroupRequest) {
    setBusy(true);
    setError("");
    try {
      const result = await postJson<HandbookRenameGroupResult & { reloadError?: string }>("/api/handbook/rename-group", request);
      setSummary(result.summary);
      const { category, subcategory, nextName } = request;
      if (result.updated) setDraft(current => {
        if (!current) return current;
        const matches = (data: HandbookEntryData) => data.category === category &&
          (subcategory === undefined || data.subcategory === subcategory);
        const entry = current.entry && matches(current.entry.data)
          ? result.summary.entries.find(e => e.id === current.id) ?? current.entry : current.entry;
        let data: HandbookEntryData;
        try {
          data = JSON.parse(current.text);
        } catch {
          return { ...current, entry };
        }
        if (!data || !matches(data)) return { ...current, entry };
        data[subcategory === undefined ? "category" : "subcategory"] = nextName;
        return { ...current, entry, text: format(data) };
      });
      notify(`Updated ${result.updated} handbook ${result.updated === 1 ? "entry" : "entries"}.`);
      if (result.reloadError) setError(result.reloadError);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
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
        const remove = action === "entry/delete";
        const data = remove ? undefined : parse(draft.text);
        const id = !draft.entry && !draft.manualId && data ? entryId(summary, data.category, data.title) : draft.id;
        const [namespace, ...path] = id.split(":");
        const used = new Set(data && handbookRequirements(data).filter(row => row.class === "advancement").map(row => row.id));
        const triggers = Object.entries(draft.triggers ?? {}).filter(([id]) => used.has(id))
          .map(([advancementId, trigger]) => ({ advancementId, trigger }));
        const result = await postJson<HandbookEntry & { reloadError?: string }>(url, remove ? { relativePath, rootKind }
          : { relativePath, rootKind, namespace, entryPath: path.join(":"), data, triggers });
        notify(remove ? `Deleted ${relativePath}` : `Saved ${result.relativePath}`);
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

  return { renameGroup, separateInstance, summary, entries, draft, setDraft, titleEdit, setTitleEdit, select, dirty, busy, error, setError, write, json, setJson, confirm, setConfirm };
}

type Book = ReturnType<typeof useHandbook>;
type Props = { book: Book; open: (entry?: HandbookEntry, create?: boolean) => void };

function GroupHeader({ book, category, subcategory, complete }: {
  book: Book; category: string; subcategory?: string; complete?: boolean;
}) {
  const name = subcategory ?? category;
  const [editing, setEditing] = useState(false);
  const toggle = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(toggle.current), []);
  return <summary title="Double-click to rename" onClick={event => {
    if (!event.detail) return;
    event.preventDefault();
    const details = event.currentTarget.parentElement as HTMLDetailsElement;
    window.clearTimeout(toggle.current);
    if (!editing && event.detail === 1) toggle.current = window.setTimeout(() => {
      details.open = !details.open;
    }, 300);
  }} onDoubleClick={event => {
    event.preventDefault();
    event.stopPropagation();
    if (!book.busy && category.trim()) setEditing(true);
  }}>
    {editing ? <input autoFocus aria-label={subcategory === undefined ? "Category name" : "Subcategory name"}
      defaultValue={name} onFocus={event => event.currentTarget.select()}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key !== "Escape" && event.key !== "Enter") return;
        event.preventDefault();
        if (event.key === "Escape") event.currentTarget.value = "";
        event.currentTarget.blur();
      }} onBlur={event => {
        setEditing(false);
        const nextName = event.currentTarget.value.trim();
        if (nextName && nextName !== name) book.renameGroup({ category, subcategory, nextName });
      }} /> : name || "Uncategorized"}
    {!editing && complete && <span className="handbook-complete">✓</span>}
  </summary>;
}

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
      {summary.configTarget && <TargetPathBadge path={summary.configPath ?? summary.configTarget.relativePath}
        source={fileSource(summary.configTarget.relativePath, summary.configTarget.rootKind === "instance")}
        mirrored={book.separateInstance && summary.configTarget.rootKind === "pack"} />}
      {(["loadDefaultEntries", "hideLockedCategories", "reduceRuneMotion"] as const).map(key => <label key={key}>
        <input type="checkbox" role="switch" checked={summary.config[key] ?? false}
          onChange={e => book.write("config", { ...summary.config, [key]: e.target.checked })} />
        {key === "loadDefaultEntries" ? "Load default entries" : key === "hideLockedCategories" ? "Hide locked categories" : "Reduce rune motion"}
      </label>)}
      <label>Entry toast delay (ticks)
        <input type="number" min="0" step="1" key={summary.config.entryToastDelayTicks ?? "default"}
          defaultValue={summary.config.entryToastDelayTicks ?? ""} placeholder="Default"
          onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
          onBlur={e => {
            const input = e.currentTarget;
            if (!input.value || !input.validity.valid) input.value = String(summary.config.entryToastDelayTicks ?? "");
            else if (input.valueAsNumber !== summary.config.entryToastDelayTicks) {
              book.write("config", { ...summary.config, entryToastDelayTicks: input.valueAsNumber });
            }
          }} />
      </label>
      <small>Changes require a restart.</small>
    </fieldset>}
  </div>;
}

const requirementLabels = {
  advancement: "Complete", item: "Collect", structure: "Visit", entry: "Complete", mine: "Mine", craft: "Craft",
};

const ruleNames = {
  advancement: "Existing advancement ID", item: "Collect item", mine: "Mine block",
  craft: "Craft item", structure: "Visit structure", entry: "Unlock another entry",
};

const triggerNames = {
  has_items: "Have item or #tag", visit_biome: "Visit biome", visit_structure: "Visit structure",
  kill_entity: "Kill mob", consume_item: "Eat / consume item", enter_dimension: "Enter dimension",
};

function RuleOptions({ current }: { current?: HandbookTriggerKind }) {
  return <>
    <optgroup label="Handbook rules">
      {handbookClasses.filter(t => t !== "advancement").map(t => <option key={t} value={t}>{ruleNames[t]}</option>)}
    </optgroup>
    <optgroup label="Automatic conditions">
      {Object.entries(triggerNames).filter(([kind]) => kind !== "visit_structure" || current === kind)
        .map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
    </optgroup>
    <optgroup label="Advanced"><option value="advancement">{ruleNames.advancement}</option></optgroup>
  </>;
}

function TriggerFields({ spec, snapshot, catalog, list, change }: {
  spec: HandbookTriggerSpec; snapshot?: Snapshot; catalog: VisualCatalog; list: string;
  change: (next: HandbookTriggerSpec) => void;
}) {
  const { kind, targets } = spec;
  const multiple = kind === "has_items";
  const items = multiple || kind === "consume_item";
  const world = snapshot?.worldgen;
  const ids = kind === "visit_biome" ? world?.biomes : kind === "visit_structure" ? world?.structures :
    kind === "enter_dimension" ? [...new Set(["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end", ...(world?.dimensions ?? [])])] : [];
  return <>
    {multiple && targets.length > 1 && <div className="handbook-segments" role="group" aria-label="Required items">
      {(["any", "all"] as const).map(match => <button key={match} aria-pressed={(spec.match ?? "any") === match}
        onClick={() => change({ ...spec, match })}>{match === "any" ? "Any" : "All"}</button>)}
    </div>}
    {targets.map((value, i) => {
      const query = value.toLowerCase();
      const tag = items && query.startsWith("#");
      const options = items ? snapshot?.items : snapshot?.entities;
      return <div key={i} className="handbook-rule-line">
        {items && <Slot catalog={catalog} ingredient={!value ? undefined : tag ? { tag: value.slice(1) } : { item: value }} decorative />}
        <input aria-label={triggerNames[kind] + " " + (i + 1)} list={list + "-" + i} value={value}
          placeholder={items ? "Find an item or type # for tags" : triggerNames[kind]}
          onChange={e => change({ ...spec, targets: targets.map((t, j) => i === j ? e.target.value : t) })} />
        <datalist id={list + "-" + i}>
          {tag ? snapshot?.tags.filter(t => t.registry === "minecraft:item" && t.id.includes(query.slice(1))).slice(0, 100)
            .map(t => <option key={t.id} value={"#" + t.id} />)
            : items || kind === "kill_entity" ? options?.filter(t => t.id.includes(query) || t.name.toLowerCase().includes(query)).slice(0, 100)
              .map(t => <option key={t.id} value={t.id}>{t.name}</option>)
            : ids?.filter(id => id.includes(query)).slice(0, 100).map(id => <option key={id} value={id} />)}
        </datalist>
        {multiple && targets.length > 1 && <button className="handbook-remove" aria-label="Remove target"
          onClick={() => change({ ...spec, targets: targets.filter((_, j) => j !== i) })}>×</button>}
      </div>;
    })}
    {multiple && <button onClick={() => change({ ...spec, targets: [...targets, ""] })}>+ Add item or #tag</button>}
  </>;
}

function RequirementRow({ row, index, book, snapshot, catalog, change, choose, remove }: {
  row: HandbookRequirement; index: number; book: Book; snapshot?: Snapshot; catalog: VisualCatalog;
  choose: (kind: string) => void;
  change: (row: HandbookRequirement) => void; remove: () => void;
}) {
  const { class: type, id } = row;
  const list = "handbook-ids-" + index;
  const spec = type === "advancement" ? book.draft?.triggers?.[id] ?? book.summary?.advancementTriggers?.[id] : undefined;
  const counted = supportsAmount(type);
  const ids = type === "advancement" ? book.summary?.advancements : snapshot?.worldgen?.structures;
  const query = id.toLowerCase();
  return <div className="handbook-rule-card">
    <div className="handbook-rule-line">
      <select aria-label="Rule" value={spec?.kind ?? type} onChange={e => choose(e.target.value)}>
        <RuleOptions current={spec?.kind} />
      </select>
      {spec && <span className="handbook-trigger-badge" title={id}>Auto-trigger</span>}
      <button className="handbook-remove" aria-label="Remove rule" onClick={remove}>×</button>
    </div>
    <div className="handbook-segments" role="group" aria-label="Rule purpose">
      <button aria-pressed={(row.type ?? "lock") === "lock"} onClick={() => change({ ...row, type: "lock" })}>
        <span aria-hidden="true">🔒</span> Unlocks entry</button>
      <button aria-pressed={row.type === "goal"} onClick={() => change({ ...row, type: "goal" })}>
        <span aria-hidden="true">✓</span> Trackable goal</button>
    </div>
    {spec ? <TriggerFields spec={spec} snapshot={snapshot} catalog={catalog} list={list}
      change={next => book.setDraft(current => current && ({ ...current, triggers: { ...current.triggers, [id]: next } }))} />
      : type === "entry" ? <select aria-label="Entry" value={id} onChange={e => change({ ...row, id: e.target.value })}>
      <option value="">Choose an entry</option>
      {id && !book.entries.some(entry => entry.id === id) && <option value={id}>{id} (missing)</option>}
      {book.entries.map(entry => <option key={entry.id} value={entry.id}>
        {entry.data.title || entry.id} · {entry.data.category}
      </option>)}
    </select> : <div className="handbook-rule-line">
      {counted && <Slot catalog={catalog} ingredient={id ? { item: id } : undefined} decorative />}
      <input aria-label={ruleNames[type]} list={list} placeholder={counted ? "Find an item" : type === "structure" ? "Find a structure" : "Find an advancement"}
        value={id} onChange={e => change({ ...row, id: e.target.value })} />
      <datalist id={list}>{counted
        ? (type === "mine" && snapshot?.blocks?.length ? snapshot.blocks : snapshot?.items)?.filter(item => item.id.includes(query) || item.name.toLowerCase().includes(query)).slice(0, 100)
          .map(item => <option key={item.id} value={item.id}>{item.name}</option>)
        : ids?.filter(value => value.includes(query)).slice(0, 100).map(value => <option key={value} value={value} />)}
      </datalist>
      {counted && <label className="handbook-amount">×
        <input aria-label="Amount" type="number" min="1" max="2147483647" step="1" value={row.amount ?? ""} placeholder="1"
          onChange={e => e.target.validity.valid && change({ ...row, amount: e.target.value ? Number(e.target.value) : undefined })} />
      </label>}
    </div>}
    <input aria-label="Custom label" placeholder="Custom label (optional)" value={row.displayName ?? ""}
      onChange={e => change({ ...row, displayName: e.target.value || undefined })} />
  </div>;
}

export function HandbookBookEditor({ book, open, snapshot }: Props & { snapshot?: Snapshot }) {
  const catalog = useMemo(() => makeCatalog(snapshot), [snapshot]);
  const [bookScale, setBookScale] = useState<2 | 3>(() => window.innerWidth >= 1500 ? 3 : 2);
  const [textureMissing, setTextureMissing] = useState(false);
  const [incomplete, setIncomplete] = useState(false);
  const { draft, entries, summary, busy, dirty, json, confirm } = book;
  if (!draft) return <div className="handbook-editor">
    <p>{book.error || (!summary ? "Loading handbook..." : "Select or create a handbook entry.")}</p>
    <button disabled={!summary?.defaultTarget} onClick={() => open(undefined, true)}>+ New Entry</button>
    {entries[0] && <button onClick={() => open(entries[0])}>Open first entry</button>}
  </div>;
  const target = draft.entry ?? summary?.defaultTarget;
  const [namespace, ...parts] = draft.id.split(":");
  const base = summary?.defaultTarget?.baseRelativeDir.split("/").slice(0, -2).join("/");
  const path = draft.entry?.relativePath ?? `${base}/${namespace}/traveller_entries/${parts.join(":") || "<entry>"}.json`;
  const data: HandbookEntryData = json ? draft.entry?.data ?? blank : JSON.parse(draft.text);
  const update = (patch: Partial<HandbookEntryData>) => {
    const next = { ...data, ...patch };
    const id = draft.entry || draft.manualId ? draft.id : entryId(summary, next.category, next.title);
    book.setDraft({ ...draft, id, text: format(next) });
  };
  const rows = handbookRequirements(data);
  const setRows = (next: HandbookRequirement[]) => book.setDraft({ ...draft, text: format(withHandbookRequirements(data, next)) });
  const choose = (kind: string, index = rows.length) => {
    const next = [...rows];
    const type = rows[index]?.type ?? "lock";
    let triggers = draft.triggers;
    if (Object.hasOwn(triggerNames, kind)) {
      const id = uniqueId(draft.id + "_unlock", new Set([...(summary?.advancements ?? []), ...Object.keys(triggers ?? {}), ...rows.map(r => r.id)]));
      next[index] = { class: "advancement", type, id };
      triggers = { ...triggers, [id]: { kind: kind as HandbookTriggerKind, targets: [""] } };
    } else next[index] = { class: kind as HandbookRequirement["class"], type, id: "" };
    book.setDraft({ ...draft, triggers, text: format(withHandbookRequirements(data, next)) });
  };
  const categories = groups(entries, "category");
  const addEntry = (category?: string, subcategory?: string) =>
    <button className="handbook-add-entry" disabled={!summary?.defaultTarget || busy}
      onClick={() => book.select(undefined, true, { category, subcategory })}>+ Add entry</button>;
  const titleInput = <input className="handbook-title-input" aria-label="Title" placeholder="Entry title"
    autoFocus onFocus={e => e.currentTarget.select()} value={data.title}
    onChange={e => update({ title: e.target.value })} onBlur={() => book.setTitleEdit(undefined)}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Escape" || e.key === "Enter") {
        e.preventDefault();
        if (e.key === "Escape" && book.titleEdit) update({ title: book.titleEdit.original });
        book.setTitleEdit(undefined);
      }
    }} />;
  const subcategory = <input aria-label="Subcategory" placeholder="Subcategory" value={data.subcategory ?? ""}
    onChange={e => update({ subcategory: e.target.value || undefined })} />;
  return <div className="handbook-editor">
    <div className="handbook-body" inert={busy}>
      <div className="handbook-toolbar">
        <div className="handbook-segments" role="group" aria-label="Preview">
          <button disabled={json} aria-pressed={!incomplete} onClick={() => setIncomplete(false)}>Unlocked</button>
          <button disabled={json} aria-pressed={incomplete} onClick={() => setIncomplete(true)}>Locked</button>
        </div>
        <div className="handbook-segments" role="group" aria-label="View">
          <button disabled={busy} aria-pressed={!json} onClick={() => {
            try {
              const parsed = parse(draft.text);
              const id = draft.entry || draft.manualId ? draft.id : entryId(summary, parsed.category, parsed.title);
              book.setDraft({ ...draft, id, text: format(parsed) });
              book.setJson(false);
              book.setError("");
            }
            catch (e) { book.setError((e as Error).message); }
          }}>Book</button>
          <button disabled={busy} aria-pressed={json} onClick={() => book.setJson(true)}>JSON</button>
        </div>
        <div className="handbook-segments" role="group" aria-label="Book zoom">
          <button disabled={json} aria-pressed={bookScale === 2} onClick={() => setBookScale(2)}>2×</button>
          <button disabled={json} aria-pressed={bookScale === 3} onClick={() => setBookScale(3)}>3×</button>
        </div>
        <div className="handbook-actions">
          <button disabled={!summary?.defaultTarget} onClick={() => open(undefined, true)}>+ New Entry</button>
          <button className="primary-button" disabled={busy || !dirty} onClick={() => book.write("entry")}>Save{dirty && " •"}</button>
          {draft.entry && <button className="handbook-delete" data-confirm={confirm} onClick={() => confirm ? book.write("entry/delete") : book.setConfirm(true)}>
            {confirm ? "Confirm delete" : "Delete"}</button>}
          {confirm && <button disabled={busy} onClick={() => book.setConfirm(false)}>Cancel</button>}
        </div>
      </div>
      {book.error && <p role="alert">{book.error}</p>}
      <div className="handbook-workspace">
      {json ? <textarea className="handbook-json" aria-label="Entry JSON" spellCheck={false} value={draft.text}
        onChange={e => book.setDraft({ ...draft, text: e.target.value })} /> :
        <div className="handbook-preview">
        <div className="handbook-stage">
          <div data-scale={bookScale} className={textureMissing ? "handbook-book handbook-book-fallback" : "handbook-book"}>
            <img className="handbook-texture-bg" alt="" src="/api/texture?path=travellers_handbook:gui/journal_background"
              onError={() => setTextureMissing(true)} onLoad={() => setTextureMissing(false)} />
            <img className="handbook-texture-overlay" alt="" src="/api/texture?path=travellers_handbook:gui/journal_overlay"
              onError={e => { e.currentTarget.hidden = true; }} />
            <section className="handbook-page-left">
              <h3>Journal Entries</h3>
              <div className="handbook-index">
                {categories.map(([category, list]) => <details key={category} open>
                  <GroupHeader book={book} category={category} complete={!incomplete} />
                  {groups(list, "subcategory").sort(([a], [b]) => Number(!!a) - Number(!!b)).map(([sub, group]) => {
                    const links = group.map(e => {
                      const selected = e.id === draft.entry?.id;
                      const requirements = selected ? rows : handbookRequirements(e.data);
                      const locked = incomplete && requirements.some(row => row.type === "lock");
                      const goal = requirements.some(row => row.type === "goal");
                      if (selected && book.titleEdit?.page === "left") return <div key={e.id}>{titleInput}</div>;
                      return <button key={e.id} aria-current={selected}
                        onClick={event => { if (!selected && event.detail < 2) open(e); }}
                        onDoubleClick={() => { if (selected) book.setTitleEdit({ page: "left", original: data.title }); }}>
                        {selected ? <span className="handbook-marker">▸</span> : goal &&
                          <span className={incomplete ? "handbook-marker handbook-pending" : "handbook-marker handbook-complete"}>
                            {incomplete ? "○" : "✓"}
                          </span>}
                        <span className={locked ? "is-locked-preview" : undefined}>{selected ? data.title : e.data.title}</span>
                      </button>;
                    });
                    return sub ? <details key={sub} open><GroupHeader book={book} category={category} subcategory={sub} />{links}{addEntry(category, sub)}</details> : links;
                  })}
                  {addEntry(category)}
                </details>)}
                {addEntry()}
              </div>
            </section>
            <section className="handbook-page-right" data-locked={incomplete && rows.some(row => row.type === "lock")}>
              {book.titleEdit?.page === "right" ? titleInput :
                <h4 className="handbook-title" title="Double-click to edit title" aria-label="Title" tabIndex={0}
                  onDoubleClick={() => book.setTitleEdit({ page: "right", original: data.title })}
                  onKeyDown={e => {
                    if (e.key === "Enter" || e.key === "F2") book.setTitleEdit({ page: "right", original: data.title });
                  }}>{data.title || "Entry title"}</h4>}
              <em>{data.category}{data.subcategory && " / " + data.subcategory}</em>
              <textarea rows={1} aria-label="Description" placeholder={incomplete ? "Incomplete description" : "Description"}
                value={incomplete ? data.incompleteDescription || data.description : data.description}
                onChange={e => update(incomplete ? { incompleteDescription: e.target.value || undefined } : { description: e.target.value })} />
              <div className="handbook-book-reqs">{rows.map((row, i) => {
                const target = row.class === "entry" && entries.find(e => e.id === row.id);
                const counted = supportsAmount(row.class);
                const item = counted && snapshot?.items.find(item => item.id === row.id);
                const label = row.displayName || (target && target.data.title) || (item && item.name) || row.id;
                const amount = counted || row.displayName ? row.amount ?? 1 : 1;
                return <div key={i} title={row.id}>
                  {!row.displayName && requirementLabels[row.class] + " "}
                  {target ? <button disabled={busy} onClick={() => open(target)}>{label}</button> : label}
                  {`: ${incomplete ? 0 : amount}/${amount}`}
                </div>;
              })}</div>
            </section>
          </div>
        </div>
        <p>Double-click any title, category, or subcategory to rename.</p>
        </div>}
      <aside className="handbook-inspector">
        {!json && <>
          <section className="handbook-card">
            <h3>Organization</h3>
            <div className="handbook-groups">
              <label>Category<input list="handbook-categories" value={data.category} onChange={e => update({ category: e.target.value })} /></label>
              <datalist id="handbook-categories">{categories.map(([name]) => <option key={name} value={name} />)}</datalist>
              <label>Subcategory{subcategory}</label>
            </div>
            <label>Hint Before Completion
              <textarea rows={2} placeholder="Hint shown while incomplete (optional)" value={data.incompleteDescription ?? ""}
                onChange={e => update({ incompleteDescription: e.target.value || undefined })} />
            </label>
          </section>
          <section className="handbook-card">
            <h3>How Players Unlock This</h3>
            {!rows.length && <p>Unlocked by default for all players.</p>}
            {rows.map((row, i) => <RequirementRow key={i} row={row} index={i} choose={kind => choose(kind, i)} book={book} snapshot={snapshot} catalog={catalog}
              change={next => setRows(rows.map((r, j) => i === j ? next : r))} remove={() => setRows(rows.filter((_, j) => i !== j))} />)}
            <select aria-label="Add Unlock Rule" value="" onChange={e => choose(e.target.value)}>
              <option value="" disabled>+ Add Unlock Rule</option>
              <RuleOptions />
            </select>
          </section>
        </>}
        <details key={draft.entry?.id ?? "new"} className="handbook-card">
          <summary>File &amp; Entry ID</summary>
          <label>Entry ID<input readOnly={!!draft.entry} value={draft.id} onChange={e => book.setDraft({ ...draft, manualId: true, id: e.target.value })} /></label>
          {target && <TargetPathBadge source={target.packName === "KubeJS" ? "KubeJS" : "OpenLoader · " + target.packName}
            path={path} mirrored={book.separateInstance && target.rootKind === "pack"} />}
        </details>
      </aside>
      </div>
    </div>
  </div>;
}
