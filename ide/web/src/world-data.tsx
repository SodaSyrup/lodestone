import { useState } from "react";
import type { EntityEntry, LootTableEntry, Snapshot, VillagerTradeEntry, WorldgenSummary } from "@lodestone/protocol";
import { Slot, type SelectEntry, type VisualCatalog } from "./visuals";
import { namespace } from "./workbench";

const views = ["Entities", "Loot Tables", "Villager Trades", "Worldgen"] as const;
const worldgenLabels = {
  biomes: "Biomes",
  structures: "Structures",
  placedFeatures: "Placed Features",
  dimensions: "Dimensions",
} as const;
const worldgenKinds = Object.keys(worldgenLabels) as (keyof WorldgenSummary)[];

type ItemContext = { catalog: VisualCatalog; select: SelectEntry };
type Matches = (...values: string[]) => boolean;

export function WorldData({ snapshot, error, catalog, select }: ItemContext & { snapshot?: Snapshot; error: string }) {
  const [view, setView] = useState<typeof views[number]>("Entities");
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const matches: Matches = (...values) => values.some((value) => value.toLowerCase().includes(query));

  return <section className="world-data" aria-label="World & Data">
    <div className="breadcrumb-bar"><strong>World &amp; Data</strong></div>
    <div className="world-data-controls">
      <div className="pills" aria-label="Registry">
        {views.map((name) => <button key={name} aria-pressed={name === view}
          onClick={() => { setView(name); setFilter(""); }}>{name}</button>)}
      </div>
      <input type="search" value={filter} onChange={(event) => setFilter(event.target.value)}
        aria-label={`Filter ${view.toLowerCase()}`} placeholder={`Filter ${view.toLowerCase()}`} />
    </div>
    <div className="world-data-scroll">
      {error && <p role="alert">{error}</p>}
      {!snapshot && !error && <p role="status">Loading snapshot…</p>}
      {snapshot && <>
        {view === "Entities" && <Entities entries={snapshot.entities ?? []} matches={matches} />}
        {view === "Loot Tables" && <LootTables entries={snapshot.lootTables ?? []} matches={matches} catalog={catalog} select={select} />}
        {view === "Villager Trades" && <VillagerTrades entries={snapshot.villagerTrades ?? []} matches={matches}
          catalog={catalog} select={select} />}
        {view === "Worldgen" && <Worldgen worldgen={snapshot.worldgen} matches={matches} />}
      </>}
    </div>
  </section>;
}

function Badge({ id }: { id: string }) {
  return <span className="world-badge">{id}</span>;
}

function Entities({ entries, matches }: { entries: EntityEntry[]; matches: Matches }) {
  const visible = entries.filter((entry) => matches(entry.id, entry.name, entry.category, entry.modId ?? ""));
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

function LootTables({ entries, matches, ...items }: ItemContext & { entries: LootTableEntry[]; matches: Matches }) {
  const visible = entries.filter((entry) => matches(entry.id) || entry.itemIds.some((id) => matches(id)));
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

function VillagerTrades({ entries, matches, ...items }: ItemContext & { entries: VillagerTradeEntry[]; matches: Matches }) {
  const professions = new Map<string, VillagerTradeEntry[]>();
  for (const entry of entries) {
    if (!matches(entry.profession) && !entry.sampleOffers.some(({ costA, costB, result }) =>
      matches(costA.item, costB?.item ?? "", result.item))) continue;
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

function Worldgen({ worldgen, matches }: { worldgen?: WorldgenSummary; matches: Matches }) {
  const [category, setCategory] = useState<keyof WorldgenSummary | "all">("all");
  const filtered = worldgenKinds.map((kind) => ({
    kind,
    ids: (worldgen?.[kind] ?? []).filter((id) => matches(id)).sort(),
  }));
  return <>
    <div className="pills worldgen-filters" aria-label="Worldgen category">
      <button aria-pressed={category === "all"} onClick={() => setCategory("all")}>All</button>
      {filtered.map(({ kind, ids }) => <button key={kind} aria-pressed={category === kind}
        onClick={() => setCategory(kind)}>{worldgenLabels[kind]} ({ids.length})</button>)}
    </div>
    {filtered.filter(({ kind }) => category === "all" || category === kind).map(({ kind, ids }) =>
      <section className="worldgen-category" key={kind}>
        <h3>{worldgenLabels[kind]} ({ids.length})</h3>
        {ids.length ? <ul>{ids.map((id) => <li key={id}><code>{id}</code><Badge id={namespace(id)} /></li>)}</ul>
          : <p>No matching entries.</p>}
      </section>)}
  </>;
}
