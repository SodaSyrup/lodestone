import { useState } from "react";
import type { EntityEntry, PackContentEntry, LootTableEntry, Snapshot, VillagerTradeEntry, WorldgenSummary } from "@lodestone/protocol";
import { Slot, type SelectEntry, type VisualCatalog } from "./visuals";
import { namespace } from "./workbench";

const packView = "Data & Resource Packs";
const views = ["Entities", "Loot Tables", "Villager Trades", "Worldgen", packView] as const;
type PackContentProps = { packs?: PackContentEntry[]; packError: string };
const worldgenLabels = {
  biomes: "Biomes",
  structures: "Structures",
  placedFeatures: "Placed Features",
  dimensions: "Dimensions",
} as const;
const worldgenKinds = Object.keys(worldgenLabels) as (keyof WorldgenSummary)[];

type ItemContext = { catalog: VisualCatalog; select: SelectEntry };
type Matches = (...values: string[]) => boolean;

type WorldView = typeof views[number];
export type WorldSelection = { view: WorldView; id?: string; kind?: keyof WorldgenSummary; label: string };

function emptyCategory(view: WorldView, snapshot?: Snapshot) {
  if (!snapshot || view === packView) return;
  const hasData = view === "Entities" ? snapshot.entities?.length
    : view === "Loot Tables" ? snapshot.lootTables?.length
    : view === "Villager Trades" ? snapshot.villagerTrades?.length
    : worldgenKinds.some((kind) => snapshot.worldgen?.[kind]?.length);
  if (!hasData) return `No ${view.toLowerCase()} in this snapshot. Start the game with the bridge to capture them.`;
}

export function WorldSidebar({ snapshot, error, open, packs, packError }: PackContentProps & {
  snapshot?: Snapshot; error: string; open: (selection: WorldSelection) => void;
}) {
  const [view, setView] = useState<WorldView>("Entities");
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const matches: Matches = (...values) => values.some((value) => value.toLowerCase().includes(query));
  const rows: Omit<WorldSelection, "view">[] = [];
  const visiblePacks = view === packView ? packs?.filter((entry) => matches(entry.name, entry.relativePath, entry.description ?? "")) : undefined;
  if (view === "Entities") {
    for (const entry of snapshot?.entities ?? []) {
      if (matches(entry.id, entry.name, entry.category, entry.modId ?? "")) rows.push({ id: entry.id, label: entry.name });
    }
  } else if (view === "Loot Tables") {
    for (const { id, itemIds } of snapshot?.lootTables ?? []) {
      if (matches(id, ...itemIds)) rows.push({ id, label: id });
    }
  } else if (view === "Villager Trades") {
    const professions = new Set<string>();
    for (const { profession, sampleOffers } of snapshot?.villagerTrades ?? []) {
      if (matches(profession) || sampleOffers.some(({ costA, costB, result }) => matches(costA.item, costB?.item ?? "", result.item))) {
        professions.add(profession);
      }
    }
    for (const id of [...professions].sort()) rows.push({ id, label: id });
  } else if (view === "Worldgen") {
    for (const kind of worldgenKinds) {
      for (const id of snapshot?.worldgen?.[kind] ?? []) {
        if (matches(id, worldgenLabels[kind])) rows.push({ id, kind, label: id });
      }
    }
  }

  const hasRows = !!(visiblePacks?.length ?? rows.length);
  const ready = view === packView ? packs : snapshot;
  const viewError = view === packView ? packError : error;
  return <>
    <div className="sidebar-controls">
      <label>Category <select value={view} onChange={(event) => {
        setView(event.target.value as WorldView);
        setFilter("");
      }}>{views.map((name) => <option key={name}>{name}</option>)}</select></label>
      <input type="search" value={filter} onChange={(event) => setFilter(event.target.value)}
        aria-label={`Filter ${view.toLowerCase()}`} placeholder={`Filter ${view.toLowerCase()}`} />
      <button disabled={!hasRows} onClick={() => open({ view, label: view })}>Open full view</button>
    </div>
    <div className="sidebar-scroll">
      {viewError && <p className="pane-message" role="alert">{viewError}</p>}
      {!ready && !viewError && <p className="pane-message" role="status">{view === packView ? "Loading packs…" : "Loading snapshot…"}</p>}
      {ready && !viewError && !hasRows && <p className="pane-message">
        {emptyCategory(view, snapshot) ?? (query ? "No matching entries." : "No packs found.")}
      </p>}
      {visiblePacks?.map((entry) => <button className="sidebar-row stacked pack-content-row" key={entry.id}
        onClick={() => open({ view, id: entry.id, label: entry.name })}>
        <span>{entry.name}</span>
        <PackMetadata entry={entry} />
      </button>)}
      {rows.map((row) => <button className="sidebar-row" key={JSON.stringify([row.kind, row.id])} title={row.id}
        onClick={() => open({ ...row, view })}>
        <span>{row.label}</span>{row.kind && <small>{worldgenLabels[row.kind]}</small>}
      </button>)}
    </div>
  </>;
}

export function WorldData({ snapshot, error, catalog, select, selection, packs, packError }: ItemContext & PackContentProps & {
  snapshot?: Snapshot; error: string; selection: WorldSelection;
}) {
  const { view, id, kind, label } = selection;
  const empty = emptyCategory(view, snapshot);
  return <section className="world-data" aria-label="World & Data">
    <div className="breadcrumb-bar"><strong>{label}</strong></div>
    <div className="world-data-scroll">
      {view === packView && (packError ? <p role="alert">{packError}</p> : packs ?
        <PackContent entries={packs.filter((entry) => !id || entry.id === id)} /> : <p role="status">Loading packs…</p>)}
      {view !== packView && error && <p role="alert">{error}</p>}
      {view !== packView && !snapshot && !error && <p role="status">Loading snapshot…</p>}
      {empty && <p>{empty}</p>}
      {view !== packView && snapshot && !empty && <>
        {view === "Entities" && <Entities entries={(snapshot.entities ?? []).filter((entry) => !id || entry.id === id)} />}
        {view === "Loot Tables" && <LootTables entries={(snapshot.lootTables ?? []).filter((entry) => !id || entry.id === id)}
          catalog={catalog} select={select} />}
        {view === "Villager Trades" && <VillagerTrades entries={(snapshot.villagerTrades ?? []).filter((entry) => !id || entry.profession === id)}
          catalog={catalog} select={select} />}
        {view === "Worldgen" && <Worldgen worldgen={snapshot.worldgen} id={id} kind={kind} />}
      </>}
    </div>
  </section>;
}

function PackContent({ entries }: { entries: PackContentEntry[] }) {
  return entries.length ? <div className="world-card-grid">
    {entries.map((entry) => <article className="world-card pack-content-card" key={entry.id}>
      <h3>{entry.name}</h3>
      <PackMetadata entry={entry} />
    </article>)}
  </div> : <p>No matching packs.</p>;
}

function PackMetadata({ entry }: { entry: PackContentEntry }) {
  return <>
    <code className="pack-content-path">{entry.relativePath}</code>
    <span className="pack-content-badges">
      {entry.hasData && <Badge id="Datapack" />}
      {(entry.hasAssets || entry.source === "resourcepack") && <Badge id="Resourcepack" />}
      {entry.source === "openloader" && <Badge id="OpenLoader" />}
      {entry.side === "client" && <Badge id="Client" />}
      {entry.side === "instance" && <Badge id="Instance" />}
      {entry.packFormat !== undefined && <Badge id={`Pack format ${entry.packFormat}`} />}
    </span>
    {entry.description && <span className="pack-content-description">{entry.description}</span>}
  </>;
}

function Badge({ id }: { id: string }) {
  return <span className="world-badge">{id}</span>;
}

function Entities({ entries: visible }: { entries: EntityEntry[] }) {
  return visible.length ? <div className="world-card-grid">
    {visible.map((entry) => {
      const largest = Math.max(1.8, entry.width, entry.height);
      return <article className="world-card" key={entry.id}>
        <h3>{entry.name}</h3>
        <code>{entry.id}</code>
        <div className="world-badges"><Badge id={entry.category} /><Badge id={entry.modId ?? namespace(entry.id)} /></div>
        <div className="hitbox" aria-label={`Hitbox ${entry.width} by ${entry.height} blocks. Player reference 1.8 blocks.`} role="img">
          <span className="hitbox-entity" style={{ width: `${100 * entry.width / largest}px`, height: `${100 * entry.height / largest}px` }} />
          <span className="hitbox-player" style={{ height: `${180 / largest}px`, width: `${60 / largest}px` }} title="Player reference" />
        </div>
        <p>{entry.width} × {entry.height} blocks · Player height 1.8</p>
      </article>;
    })}
  </div> : <p>No matching entities.</p>;
}

function ItemSlot({ item, catalog, select }: ItemContext & { item: { item: string; count?: number } }) {
  return <Slot ingredient={{ item: item.item }} count={item.count} catalog={catalog} onSelect={select} />;
}

function LootTables({ entries: visible, ...items }: ItemContext & { entries: LootTableEntry[] }) {
  return visible.length ? <div className="world-card-grid">
    {visible.map((entry) => <article className="world-card" key={entry.id}>
      <h3><code>{entry.id}</code></h3>
      <p>{entry.poolsCount} {entry.poolsCount === 1 ? "pool" : "pools"}</p>
      <div className="world-slots">
        {entry.itemIds.map((id, index) => <ItemSlot key={index} item={{ item: id }} {...items} />)}
      </div>
    </article>)}
  </div> : <p>No matching loot tables.</p>;
}

function VillagerTrades({ entries, ...items }: ItemContext & { entries: VillagerTradeEntry[] }) {
  const professions = new Map<string, VillagerTradeEntry[]>();
  for (const entry of entries) {
    const levels = professions.get(entry.profession) ?? [];
    levels.push(entry);
    professions.set(entry.profession, levels);
  }
  return professions.size ? <div className="world-card-grid">
    {[...professions].sort(([a], [b]) => a.localeCompare(b)).map(([profession, levels]) =>
      <article className="world-card" key={profession}>
        <h3><code>{profession}</code></h3>
        {levels.sort((a, b) => a.level - b.level).map((level, index) => <section key={index}>
          <h4>Level {level.level} · {level.listingCount} {level.listingCount === 1 ? "listing" : "listings"}</h4>
          {level.listingCount > level.sampleOffers.length && <p>{level.sampleOffers.length} sample offers</p>}
          {level.sampleOffers.map(({ costA, costB, result }, index) => <div className="world-slots trade-row" key={index}>
            <ItemSlot item={costA} {...items} />
            {costB && <><span aria-label="plus">+</span><ItemSlot item={costB} {...items} /></>}
            <span aria-label="for">→</span>
            <ItemSlot item={result} {...items} />
          </div>)}
        </section>)}
      </article>)}
  </div> : <p>No matching villager trades.</p>;
}

function Worldgen({ worldgen, id, kind }: { worldgen?: WorldgenSummary; id?: string; kind?: keyof WorldgenSummary }) {
  const [category, setCategory] = useState<keyof WorldgenSummary | "all">(kind ?? "all");
  const filtered = worldgenKinds.map((kind) => ({
    kind,
    ids: (worldgen?.[kind] ?? []).filter((entry) => !id || entry === id).sort(),
  }));
  return <>
    {!kind && <div className="pills worldgen-filters" aria-label="Worldgen category">
      <button aria-pressed={category === "all"} onClick={() => setCategory("all")}>All</button>
      {filtered.map(({ kind, ids }) => <button key={kind} aria-pressed={category === kind}
        onClick={() => setCategory(kind)}>{worldgenLabels[kind]} ({ids.length})</button>)}
    </div>}
    {filtered.filter(({ kind }) => category === "all" || category === kind).map(({ kind, ids }) =>
      <section className="worldgen-category" key={kind}>
        <h3>{worldgenLabels[kind]} ({ids.length})</h3>
        {ids.length ? <ul>{ids.map((id) => <li key={id}><code>{id}</code><Badge id={namespace(id)} /></li>)}</ul>
          : <p>No {worldgenLabels[kind].toLowerCase()} in this snapshot.</p>}
      </section>)}
  </>;
}
