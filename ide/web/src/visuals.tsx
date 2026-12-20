import { createContext, useContext, useState, type CSSProperties } from "react";
import type { ItemEntry, RecipeEntry, RecipeIngredient, RegistryKind, Snapshot } from "@lodestone/protocol";

export const LiveIcons = createContext(false);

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

export function Slot({ ingredient, catalog, item, count, onSelect, decorative }: {
  ingredient?: RecipeIngredient | null;
  catalog: VisualCatalog;
  item?: ItemEntry;
  count?: number;
  decorative?: boolean;
  onSelect?: SelectEntry;
}) {
  const live = useContext(LiveIcons);
  if (!ingredient && !item) return <span className="slot empty-slot" aria-hidden="true" />;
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
    {live && !tagId && itemId ? <BridgeIcon key={itemId} id={itemId} fallback={badge} /> : badge}
    {count !== undefined && count > 1 && <span className="slot-count">{count}</span>}
    <span className="item-tooltip" role="tooltip">
      <strong>{tagId ? `#${title}` : title}</strong>
      <code>{tagId ? "#" : ""}{id}</code>
      <span>{namespace}</span>
      {entry && <span>Max stack size {entry.maxStackSize}</span>}
      {entry?.tooltip?.map((line, index) => <span className="lore" key={index}>{line}</span>)}
      {members?.slice(0, 6).map((member) => <code key={member}>{tagId ? "" : "#"}{member}</code>)}
      {members && members.length > 6 && <span>{members.length - 6} more</span>}
    </span>
  </>;
  const label = `${tagId ? "Tag " : ""}${title}, ${id}`;
  return onSelect
    ? <button type="button" className="slot" aria-label={label} onClick={() => onSelect(tagId ? "tags" : "items", id, tagId ? "minecraft:item" : undefined)}>{children}</button>
    : <span className="slot" tabIndex={decorative ? undefined : 0} aria-label={label}>{children}</span>;
}

function BridgeIcon({ id, fallback }: { id: string; fallback: React.ReactNode }) {
  const [failed, setFailed] = useState(false);
  return failed ? fallback : <img className="slot-icon" alt="" loading="lazy"
    src={`/api/icon?${new URLSearchParams({ item: id })}`} onError={() => setFailed(true)} />;
}

export function RecipeCard({ recipe, catalog, onSelect, onOpen, heading, compact }: {
  recipe: RecipeEntry;
  catalog: VisualCatalog;
  onSelect: SelectEntry;
  onOpen?: () => void;
  heading?: string;
  compact?: boolean;
}) {
  const type = recipe.type.split(":").at(-1) ?? recipe.type;
  const crafting = (type === "crafting" || type.startsWith("crafting_")) || (recipe.grid && recipe.width && recipe.height);
  const furnace = ["smelting", "blasting", "smoking", "campfire_cooking"].includes(type);
  const smithing = type.startsWith("smithing");
  const width = recipe.width ?? 3;
  const height = recipe.height ?? 3;
  const layout = recipe.grid ?? recipe.ingredients;
  const cells = Array.from({ length: 9 }, (_, index) => {
    const row = Math.floor(index / 3);
    const column = index % 3;
    return row < height && column < width ? layout[row * width + column] : null;
  });
  const slots = (inputs: (RecipeIngredient | null | undefined)[]) => inputs.map((input, index) =>
    <Slot key={index} ingredient={input} catalog={catalog} onSelect={onSelect} />);
  return <article className={`recipe-card ${compact ? "compact-recipe" : ""}`}>
    <div className="recipe-heading">
      <div>
        {onOpen ? <button className="recipe-link" onClick={onOpen}>{recipe.id}</button> : <strong>{heading ?? recipe.id}</strong>}
        <small>{type.replaceAll("_", " ")}</small>
      </div>
    </div>
    <div className="recipe-flow">
      <div className={crafting ? "craft-grid" : "ingredient-row"}>
        {smithing ? ["Template", "Base", "Addition"].map((label, index) => (
          <div className="labeled-slot" key={label}>
            <Slot ingredient={recipe.ingredients[index]} catalog={catalog} onSelect={onSelect} />
            <small>{label}</small>
          </div>
        )) : slots(crafting ? cells : recipe.ingredients)}
      </div>
      <span className="recipe-arrow" aria-hidden="true">{furnace && <span className="flame">♨</span>}→</span>
      <Slot ingredient={{ item: recipe.result.item }} count={recipe.result.count} catalog={catalog} onSelect={onSelect} />
    </div>
  </article>;
}
