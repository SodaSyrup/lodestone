import { useEffect, useMemo, useRef, useState } from "react";
import type { BlockEntry, RegistryEntry, RegistryKind, Snapshot } from "@lodestone/protocol";
import { getJson } from "./compare";
import { Slot, type SelectEntry, type VisualCatalog } from "./visuals";
import { matchObliteratorItem, type ObliteratorState } from "./obliterator";

export const registryLabels = { items: "Items", tags: "Tags", recipes: "Recipes" } as const;
export type ExplorerKind = RegistryKind | "blocks";
const explorerLabels = { ...registryLabels, blocks: "Blocks" };
export const registryKinds: RegistryKind[] = ["items", "tags", "recipes"];

const paths = {
  brand: "M9 1 16 5v8l-7 4-7-4V5z M2 5l7 4 7-4M9 9v8",
  explorer: "M6 4V2h7l3 3v9h-2M3 5h7l3 3v8H3z M6 10h4m-4 3h4",
  search: "M13 8a5 5 0 1 1-10 0 5 5 0 0 1 10 0zm-1.5 3.5L16 16",
  git: "M5 5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm8-11a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM5 5v8m8-7c0 6-8 2-8 7",
  compare: "M6 3v12m-3-9 3-3 3 3m3 9V3m-3 9 3 3 3-3",
  mods: "M3 3h5v5H3z M10 3h5v5h-5z M3 10h5v5H3z M10 10h5v5h-5z",
  progression: "M2 7h4v4H2z M12 2h4v4h-4z M12 12h4v4h-4z M6 9h3V4h3m-3 5v5h3",
  pending: "M3 5h12v10H3z M6 2h6v3m-6 4h6m-6 3h4",
  bridge: "M7 2v4m4-4v4M5 6h8v3a4 4 0 0 1-8 0zm4 7v4",
  inspector: "M2 3h14v12H2z M11 3v12",
  panel: "M2 3h14v12H2z M2 10h14",
  items: "M9 2l6 3.5v7L9 16l-6-3.5v-7z M3 5.5 9 9l6-3.5M9 9v7",
  blocks: "M3 5l6-3 6 3v8l-6 3-6-3z M3 5l6 3 6-3M9 8v8",
  world: "M9 2a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M2 9h14M9 2c-4 4-4 10 0 14m0-14c4 4 4 10 0 14",
  tags: "M2 3h7l7 7-6 6-8-8z M5 6h.1",
  recipes: "M3 3h12v12H3z M7 3v12m4-12v12M3 7h12M3 11h12",
  close: "m5 5 8 8m0-8-8 8",
  chevron: "m7 4 5 5-5 5",
  folder: "M2 5h5l2 2h7v8H2z",
  kubejs: "m5 4-4 5 4 5m8-10 4 5-4 5M10 3 8 15",
  obliterator: "M16 9a7 7 0 1 1-14 0 7 7 0 0 1 14 0zM4 4l10 10",
  terminal: "m3 5 4 4-4 4m6 0h6",
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className={`icon icon-${name}`} aria-hidden="true" viewBox="0 0 18 18" fill="none"
    stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

export function namespace(id: string) {
  return id.includes(":") ? id.split(":")[0] : "minecraft";
}

export function entryName(id: string) {
  return id.slice(id.indexOf(":") + 1);
}

export function openEntry(select: SelectEntry, kind: RegistryKind, entry: RegistryEntry) {
  select(kind, entry.id, "registry" in entry ? entry.registry : undefined);
}

export function EntryIcon({ kind, entry, catalog }: {
  kind: ExplorerKind; entry: RegistryEntry; catalog: VisualCatalog;
}) {
  return "name" in entry
    ? <span className="mini-slot" aria-hidden="true"><Slot item={entry} catalog={catalog} decorative /></span>
    : <Icon name={kind} />;
}

export function Explorer({ snapshot, catalog, active, select, loading, error, obliterator }: {
  obliterator: ObliteratorState;
  snapshot?: Snapshot; catalog: VisualCatalog; active?: string; select: (kind: ExplorerKind, id: string, registry?: string) => void; loading: boolean; error: string;
}) {
  const [filter, setFilter] = useState("");
  const [blockEntitiesOnly, setBlockEntitiesOnly] = useState(false);
  const hasBlockEntities = snapshot?.blocks?.some((block) => !!block.blockEntityType);
  const filterBlockEntities = hasBlockEntities && blockEntitiesOnly;
  const query = filter.trim().toLowerCase();
  const groups = useMemo(() => ([...registryKinds, "blocks"] as const).map((kind) => {
    const folders = new Map<string, (RegistryEntry | BlockEntry)[]>();
    for (const entry of snapshot?.[kind] ?? []) {
      if (kind === "blocks" && filterBlockEntities && !("blockEntityType" in entry && entry.blockEntityType)) continue;
      if (query && !entry.id.toLowerCase().includes(query) &&
        !("name" in entry && entry.name.toLowerCase().includes(query))) continue;
      const name = namespace(entry.id);
      const entries = folders.get(name) ?? [];
      entries.push(entry);
      folders.set(name, entries);
    }
    return { kind, folders: [...folders].sort(([a], [b]) => a.localeCompare(b)),
      count: [...folders.values()].reduce((total, entries) => total + entries.length, 0) };
  }), [snapshot, query, filterBlockEntities]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const isOpen = (key: string, initial: boolean) => expanded[key] ?? initial;
  const toggle = (key: string, initial: boolean) =>
    setExpanded((current) => ({ ...current, [key]: !(current[key] ?? initial) }));

  return <>
    <div className="sidebar-controls"><input type="search" aria-label="Filter explorer" placeholder="Filter registry tree"
      maxLength={200} value={filter} onChange={(event) => setFilter(event.target.value)} /></div>
    <div className="sidebar-scroll">
      {error && <p className="pane-message" role="alert">{error}</p>}
      {loading && !snapshot && <p className="pane-message" role="status">Loading registries…</p>}
      {snapshot && groups.map(({ kind, folders, count }) => {
        const open = isOpen(kind, kind === "recipes" || !!query);
        return <section key={kind}>
          <div className="tree-group-row">
            <button className="tree-group" aria-expanded={open} onClick={() => toggle(kind, kind === "recipes" || !!query)}>
              <Icon name="chevron" /><Icon name={kind} />{explorerLabels[kind]}<span className="tree-count">{count}</span>
            </button>
            {kind === "blocks" && hasBlockEntities &&
              <button className="block-entity-filter" aria-pressed={blockEntitiesOnly} onClick={() => {
                setBlockEntitiesOnly(!blockEntitiesOnly);
                if (!blockEntitiesOnly) setExpanded((current) => ({ ...current, blocks: true }));
              }}>Block Entities</button>}
          </div>
          {open && folders.map(([name, entries]) => {
            const folder = `${kind}:${name}`;
            const initial = !!query || name === "kubejs" || (kind === "blocks" && (name === "minecraft" || !!filterBlockEntities));
            const show = isOpen(folder, initial);
            return <div key={folder}>
              <button className="tree-folder" aria-expanded={show} onClick={() => toggle(folder, initial)}>
                <Icon name="chevron" /><Icon name="folder" />{name}<span className="tree-count">{entries.length}</span>
              </button>
              {show && entries.map((entry) => {
                const key = entryKey(kind, entry.id, "registry" in entry ? entry.registry : undefined);
                const obliterated = kind === "items" && matchObliteratorItem(entry.id, obliterator.summary?.config).blacklisted.length > 0;
                return <button className={obliterated ? "tree-entry is-obliterated" : "tree-entry"} key={key} aria-current={key === active ? "true" : undefined}
                  title={obliterated ? `${entry.id} · Obliterated` : "registry" in entry ? `${entry.id} · ${entry.registry}` : entry.id}
                  onClick={() => select(kind, entry.id, "registry" in entry ? entry.registry : undefined)}>
                  {"defaultState" in entry ? <Icon name="blocks" /> : <EntryIcon kind={kind} entry={entry} catalog={catalog} />}
                  <span>{entryName(entry.id)}{obliterated && <span className="obliterator-dot" aria-label="Obliterated" />}</span>
                </button>;
              })}
            </div>;
          })}
        </section>;
      })}
      {snapshot && query && groups.every(({ count }) => !count) && <p className="pane-message">No matching entries.</p>}
    </div>
  </>;
}

export function entryKey(kind: ExplorerKind, id: string, registry?: string) {
  return JSON.stringify([kind, id, registry ?? (kind === "tags" ? "minecraft:item" : "")]);
}

const pageSize = 25;
type Match = { kind: RegistryKind; entry: RegistryEntry };
type SearchPage = { entries: RegistryEntry[]; hasMore: boolean };
const filters = ["all", ...registryKinds] as const;
type Filter = typeof filters[number];

function useRegistrySearch(query: string, filter: Filter, page: number, activeId: string | undefined, revision: number) {
  const [result, setResult] = useState<{ key: string; matches: Match[]; hasMore: boolean; error: string }>();
  const key = JSON.stringify([query, filter, page, activeId, revision]);
  useEffect(() => {
    if (!activeId || !query) return;
    const controller = new AbortController();
    const kinds = filter === "all" ? registryKinds : [filter];
    const params = new URLSearchParams({ q: query, limit: String(pageSize), offset: String(page * pageSize) });
    const timer = window.setTimeout(() => {
      void Promise.all(kinds.map(async (kind) => ({
        kind, ...await getJson<SearchPage>(`/api/registry/${kind}?${params}`, controller.signal),
      }))).then((pages) => {
        if (controller.signal.aborted) return;
        setResult({ key, error: "", hasMore: pages.some(({ hasMore }) => hasMore),
          matches: pages.flatMap(({ kind, entries }) => entries.map((entry) => ({ kind, entry }))) });
      }).catch(() => {
        if (!controller.signal.aborted) setResult({ key, matches: [], hasMore: false, error: "Could not search registries." });
      });
    }, 140);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [key, activeId, query, filter, page]);
  return activeId && query && result?.key === key ? result : undefined;
}

function SearchRow({ match: { kind, entry }, catalog, select }: {
  match: Match; catalog: VisualCatalog; select: SelectEntry;
}) {
  return <button className="search-result" onClick={() => openEntry(select, kind, entry)}>
    <EntryIcon kind={kind} entry={entry} catalog={catalog} />
    <span><strong>{"name" in entry ? entry.name : entryName(entry.id)}</strong>
      <code>{entry.id}{"registry" in entry ? ` · ${entry.registry}` : ""}</code></span>
  </button>;
}

interface SearchProps {
  activeId?: string;
  revision: number;
  catalog: VisualCatalog;
  select: SelectEntry;
}

export function SearchPane({ activeId, revision, catalog, select, visible }: SearchProps & { visible: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (visible) input.current?.focus();
  }, [visible]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(0);
  const result = useRegistrySearch(query.trim(), filter, page, activeId, revision);
  return <>
    <div className="sidebar-controls">
      <input ref={input} type="search" aria-label="Search registries" placeholder="Search registries" maxLength={200}
        value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} />
      <div className="pills">{filters.map((kind) => <button key={kind} aria-pressed={kind === filter}
        onClick={() => { setFilter(kind); setPage(0); }}>{kind === "all" ? "All" : registryLabels[kind]}</button>)}</div>
    </div>
    <div className="sidebar-scroll">
      <SearchStatus query={query.trim()} result={result} />
      {result?.matches.map((match) => <SearchRow key={matchKey(match)} match={match} catalog={catalog} select={select} />)}
      {(page > 0 || result?.hasMore) && <div className="pagination">
        <button disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
        <span>Page {page + 1}</span>
        <button disabled={!result?.hasMore} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
    </div>
  </>;
}

function matchKey({ kind, entry }: Match) {
  return entryKey(kind, entry.id, "registry" in entry ? entry.registry : undefined);
}

function SearchStatus({ query, result }: { query: string; result: ReturnType<typeof useRegistrySearch> }) {
  if (!query) return <p className="pane-message">Enter a name or registry ID.</p>;
  if (!result) return <p className="pane-message" role="status">Searching…</p>;
  if (result.error) return <p className="pane-message" role="alert">{result.error}</p>;
  if (!result.matches.length) return <p className="pane-message">No matching entries.</p>;
  return null;
}

export function QuickOpen({ close, commands, activeId, revision, catalog, select }: SearchProps & {
  close: () => void; commands: { name: string; run: () => void }[];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const text = query.trim();
  const result = useRegistrySearch(text, "all", 0, activeId, revision);
  const visibleCommands = commands.filter(({ name }) => name.toLowerCase().includes(text.toLowerCase()));
  const matches = result?.matches ?? [];
  const count = matches.length + visibleCommands.length;
  const active = Math.min(index, Math.max(0, count - 1));
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    dialog.current?.querySelector('[data-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, result]);

  return <dialog className="quick-open" ref={dialog} onClose={close} aria-label="Quick Open"
    onKeyDown={(event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (count) setIndex((active + count + (event.key === "ArrowDown" ? 1 : -1)) % count);
      }
    }}>
    <form onSubmit={(event) => {
      event.preventDefault();
      const match = matches[active];
      if (match) openEntry(select, match.kind, match.entry);
      else if (visibleCommands[active - matches.length]) visibleCommands[active - matches.length].run();
      else return;
      close();
    }}>
      <input autoFocus type="search" aria-label="Search entries or commands" maxLength={200}
        placeholder="Search entries or commands" value={query}
        onChange={(event) => { setQuery(event.target.value); setIndex(0); }} />
    </form>
    <div className="quick-results">
      {matches.map((match, row) => <div data-current={active === row} key={matchKey(match)}>
        <SearchRow match={match} catalog={catalog} select={(...args) => { select(...args); close(); }} />
      </div>)}
      {visibleCommands.map(({ name, run }, row) => <div data-current={active === row + matches.length} key={name}>
        <button className="search-result" onClick={() => { run(); close(); }}><Icon name="terminal" />{name}</button>
      </div>)}
      {!!text && !matches.length && !visibleCommands.length &&
        (activeId ? <SearchStatus query={text} result={result} /> : <p className="pane-message">No active snapshot.</p>)}
    </div>
    <footer><span>↑ ↓ Navigate</span><span>Enter Open</span><span>Esc Close</span></footer>
  </dialog>;
}
