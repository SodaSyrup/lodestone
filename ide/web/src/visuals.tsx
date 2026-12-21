import { createContext, useContext, useEffect, useRef, useState, type CSSProperties } from "react";
import type { ItemEntry, KubeJsInsertRequest, RecipeEntry, RecipeIngredient, RegistryKind, Snapshot } from "@lodestone/protocol";

export const AssetRevision = createContext("0");

export type KubeJsAction = (request: KubeJsInsertRequest) => Promise<void>;

export type SelectEntry = (kind: RegistryKind, id: string, registry?: string) => void;

type Catalog = Pick<Snapshot, "items" | "tags">;
export function makeCatalog(data?: Catalog) {
  const items = new Map(data?.items.map((item) => [item.id, item]));
  const tags = new Map(data?.tags.filter((tag) => tag.registry === "minecraft:item").map((tag) => [tag.id, tag]));
  const memberships = new Map<string, string[]>();
  for (const tag of tags.values()) {
    for (const id of tag.entries) {
      const current = memberships.get(id) ?? [];
      current.push(tag.id);
      memberships.set(id, current);
    }
  }
  return { items, tags, memberships };
}

export type VisualCatalog = ReturnType<typeof makeCatalog>;

function colorFor(id: string) {
  let hash = 0;
  for (const char of id) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return hash % 360;
}

function itemTitle(id: string) {
  return (id.split(":").at(-1) ?? id).split(/[_/]+/).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

function guiTexture(path: string, revision: string) {
  return `/api/texture?${new URLSearchParams({ path: `minecraft:gui/${path}`, v: revision })}`;
}

export function Slot({ ingredient, catalog, item, count, onSelect, decorative, output, inContainer, status }: {
  ingredient?: RecipeIngredient | null;
  catalog: VisualCatalog;
  item?: ItemEntry;
  count?: number;
  decorative?: boolean;
  output?: boolean;
  status?: "Obliterated";
  inContainer?: boolean;
  onSelect?: SelectEntry;
}) {
  const revision = useContext(AssetRevision);
  const className = `slot${output ? " slot-output" : ""}${status ? " is-obliterated" : ""}`;
  const style = inContainer ? undefined : {
    "--slot-texture": `url("${guiTexture("sprites/container/slot", revision)}")`,
  } as CSSProperties;
  if (!ingredient && !item) return <span className={`${className} empty-slot`} style={style} aria-hidden="true" />;
  const tagId = ingredient && "tag" in ingredient ? ingredient.tag : undefined;
  const itemId = ingredient && "item" in ingredient ? ingredient.item : item?.id;
  const id = tagId ?? itemId!;
  const entry = item ?? (itemId ? catalog.items.get(itemId) : undefined);
  const namespace = entry?.modId ?? id.split(":")[0];
  const title = entry?.name ?? itemTitle(id);
  const members = tagId ? catalog.tags.get(tagId)?.entries : catalog.memberships.get(id);
  const badge = <span aria-hidden="true" className={`pixel-badge ${tagId ? "tag-badge" : ""}`}
    style={{ "--hue": colorFor(`${namespace}/${id}`) } as CSSProperties}>{tagId ? "#" : title.charAt(0)}</span>;
  const children = <>
    {!tagId && itemId ? <ItemIcon key={`${itemId}:${revision}`} id={itemId} revision={revision}
      fallback={itemId.startsWith("minecraft:") ? null : badge} /> : badge}
    {count !== undefined && count > 1 && <span className="slot-count">{count}</span>}
    <span className="item-tooltip" role="tooltip">
      <strong>{tagId ? `#${title}` : title}</strong>
      {status && <span className="obliterator-chip">{status}</span>}
      <code>{tagId ? "#" : ""}{id}</code>
      <span className="item-namespace">{namespace}</span>
      {entry && <span>Max stack size {entry.maxStackSize}</span>}
      {entry?.tooltip?.map((line, index) => <span className="lore" key={index}>{line}</span>)}
      {members?.slice(0, 6).map((member) => <code key={member}>{tagId ? "" : "#"}{member}</code>)}
      {members && members.length > 6 && <span>{members.length - 6} more</span>}
    </span>
  </>;
  const label = `${tagId ? "Tag " : ""}${title}, ${id}${status ? `, ${status}` : ""}`;
  return onSelect
    ? <button type="button" className={className} style={style} aria-label={label} onClick={() => onSelect(tagId ? "tags" : "items", id, tagId ? "minecraft:item" : undefined)}>{children}</button>
    : <span className={className} style={style} tabIndex={decorative ? undefined : 0} aria-label={label}>{children}</span>;
}

function FurnaceSprite({ station, sprite, revision }: {
  station: string;
  sprite: "lit_progress" | "burn_progress";
  revision: string;
}) {
  const flame = sprite === "lit_progress";
  return <img className={flame ? "furnace-flame" : "recipe-arrow"} alt=""
    src={guiTexture(`sprites/container/${station}/${sprite}`, revision)} />;
}

function ItemIcon({ id, revision, fallback }: { id: string; revision: string; fallback: React.ReactNode }) {
  const [failed, setFailed] = useState(false);
  return failed ? fallback : <img className="slot-icon" alt="" loading="lazy"
    src={`/api/icon?${new URLSearchParams({ item: id, v: revision })}`} onError={() => setFailed(true)} />;
}

export function CopyKubeJs({ id, onKubeJsAction }: { id: string; onKubeJsAction?: KubeJsAction }) {
  const [message, setMessage] = useState("");
  const reset = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(reset.current), []);
  return <div className="recipe-copy">
    <div className="kubejs-actions"><button type="button" onClick={async () => {
      try {
        await navigator.clipboard.writeText(`event.remove({ id: ${JSON.stringify(id)} })`);
        setMessage("Copied KubeJS");
        clearTimeout(reset.current);
        reset.current = setTimeout(() => setMessage(""), 2000);
      } catch {
        clearTimeout(reset.current);
        setMessage("Could not copy KubeJS.");
      }
    }}>Copy KubeJS</button>
      {onKubeJsAction && <button type="button" onClick={() =>
        void onKubeJsAction({ action: "remove_recipe", id })}>Remove in KubeJS</button>}
    </div>
    <span role="status">{message}</span>
  </div>;
}

export function RecipeCard({ recipe, catalog, onSelect, onOpen, heading, compact, showCopy = true, onKubeJsAction }: {
  recipe: RecipeEntry;
  catalog: VisualCatalog;
  onSelect: SelectEntry;
  onOpen?: () => void;
  heading?: string;
  compact?: boolean;
  showCopy?: boolean;
  onKubeJsAction?: KubeJsAction;
}) {
  const revision = useContext(AssetRevision);
  const type = recipe.type.split(":").at(-1) ?? recipe.type;
  const crafting = type === "crafting" || type.startsWith("crafting_");
  const furnace = ["smelting", "blasting", "smoking", "campfire_cooking"].includes(type);
  const defaultCookingTime = type === "campfire_cooking" ? 600 : type === "smelting" ? 200 : 100;
  const cookingTime = recipe.cookingTime ?? defaultCookingTime;
  const cookingSeconds = cookingTime / 20;
  const experience = recipe.experience ?? 0;
  const smithing = type.startsWith("smithing");
  const station = type === "blasting" ? "blast_furnace" : type === "smoking" ? "smoker" : "furnace";
  const container = crafting ? "crafting_table" : furnace ? station : smithing ? "smithing" : undefined;
  const width = recipe.width ?? 3;
  const height = recipe.height ?? 3;
  const layout = recipe.grid ?? recipe.ingredients;
  const cells = Array.from({ length: 9 }, (_, index) => {
    const row = Math.floor(index / 3);
    const column = index % 3;
    return row < height && column < width ? layout[row * width + column] : null;
  });
  const slots = (inputs: (RecipeIngredient | null | undefined)[], inContainer = false) => inputs.map((input, index) =>
    <Slot key={index} ingredient={input} catalog={catalog} onSelect={onSelect} inContainer={inContainer} />);
  const result = <Slot ingredient={recipe.result ? { item: recipe.result.item } : undefined} count={recipe.result?.count}
    catalog={catalog} onSelect={onSelect} inContainer={!!container} output />;
  return <article className={`recipe-card ${compact ? "compact-recipe" : ""}`}>
    <div className="recipe-heading">
      <div>
        {onOpen ? <button className="recipe-link" onClick={onOpen}>{recipe.id}</button> : <strong>{heading ?? recipe.id}</strong>}
        <small>{type.replaceAll("_", " ")}</small>
        {furnace && <small className="recipe-processing-time">
          {cookingSeconds.toFixed(1)}s · {cookingTime}t{experience > 0 && ` · ${experience} XP`}
        </small>}
      </div>
      {showCopy && <CopyKubeJs id={recipe.id} onKubeJsAction={onKubeJsAction} />}
    </div>
    {container ? <>
      <div className={`recipe-container ${crafting ? "crafting-container" : furnace ? "furnace-container" : "smithing-container"}`}
        style={{
          backgroundImage: `url("${guiTexture(`container/${container}`, revision)}")`,
          "--cooking-preview-duration": furnace ? `${Math.min(10, Math.max(1.5, cookingSeconds))}s` : undefined,
        } as CSSProperties}>
        {crafting && <div className="container-inputs">{slots(cells, true)}</div>}
        {furnace && <>
          <div className="container-inputs">{slots([recipe.ingredients[0]], true)}</div>
          <FurnaceSprite station={station} sprite="lit_progress" revision={revision} />
          <FurnaceSprite station={station} sprite="burn_progress" revision={revision} />
        </>}
        {smithing && <div className="container-inputs">
          {slots([recipe.ingredients[0], recipe.ingredients[1], recipe.ingredients[2]], true)}
        </div>}
        {result}
      </div>
      {furnace && recipe.ingredients.length > 1 && <div className="slot-list">{slots(recipe.ingredients.slice(1))}</div>}
    </> : <div className="workstation-layout">
      <div className="workstation-grid">{slots(layout.length ? layout : [null])}</div>
      <div className="workstation-result">
        <code className="workstation-badge">{recipe.type}</code>
        <FurnaceSprite station="furnace" sprite="burn_progress" revision={revision} />
        {result}
      </div>
    </div>}
  </article>;
}
