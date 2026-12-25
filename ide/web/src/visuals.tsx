import { EditAnywhereContext } from "./context-menu";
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
  const editAnywhere = useContext(EditAnywhereContext);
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
  const onContextMenu = itemId && editAnywhere
    ? (event: React.MouseEvent) => editAnywhere.openItemMenu(event, itemId) : undefined;
  return onSelect
    ? <button type="button" className={className} style={style} aria-label={label} onContextMenu={onContextMenu} onClick={() => onSelect(tagId ? "tags" : "items", id, tagId ? "minecraft:item" : undefined)}>{children}</button>
    : <span className={className} style={style} tabIndex={decorative ? undefined : 0} aria-label={label} onContextMenu={onContextMenu}>{children}</span>;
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

export function RegistryId({ id }: { id: string }) {
  return id.split(/(?<=[:/_])/).map((part, index) => <span key={index}>{index > 0 && <wbr />}{part}</span>);
}

export function WorkstationArrow() {
  const [failed, setFailed] = useState(false);
  return <span className="workstation-arrow" aria-hidden="true">{failed ? "→" :
    <img alt="" src="/api/texture?path=minecraft:gui/sprites/container/furnace/burn_progress" onError={() => setFailed(true)} />}</span>;
}

export function CopyKubeJs({ id, onKubeJsAction, onEdit }: { id: string; onKubeJsAction?: KubeJsAction; onEdit?: () => void }) {
  const [message, setMessage] = useState("");
  const reset = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(reset.current), []);
  return <div className="recipe-copy">
    <div className="kubejs-actions"><button type="button" title="Copy KubeJS" aria-label="Copy KubeJS" onClick={async () => {
      try {
        await navigator.clipboard.writeText(`event.remove({ id: ${JSON.stringify(id)} })`);
        setMessage("Copied KubeJS");
        clearTimeout(reset.current);
        reset.current = setTimeout(() => setMessage(""), 2000);
      } catch {
        clearTimeout(reset.current);
        setMessage("Could not copy KubeJS.");
      }
    }}>Copy</button>
      {onEdit && <button type="button" title="Edit in KubeJS" aria-label="Edit in KubeJS" onClick={onEdit}>Edit</button>}
      {onKubeJsAction && <button type="button" title="Remove in KubeJS" aria-label="Remove in KubeJS" onClick={() =>
        void onKubeJsAction({ action: "remove_recipe", id })}>Remove</button>}
    </div>
    <span role="status">{message}</span>
  </div>;
}

const workstationItems: Record<string, string> = {
  "minecraft:stonecutting": "minecraft:stonecutter",
  "sawmill:woodcutting": "sawmill:sawmill",
  "meadow:woodcutting": "meadow:woodcutter",
  "create:cutting": "create:mechanical_saw",
  "create:mixing": "create:mechanical_mixer",
  "create:pressing": "create:mechanical_press",
  "create:deploying": "create:deployer",
  "create:milling": "create:millstone",
  "create:crushing": "create:crushing_wheel",
  "create:filling": "create:spout",
  "create:splashing": "create:encased_fan",
  "create:haunting": "create:encased_fan",
  "create:mechanical_crafting": "create:mechanical_crafter",
  "create:sequenced_assembly": "create:precision_mechanism",
  "create:item_application": "create:brass_casing",
  "farmersdelight:cooking": "farmersdelight:cooking_pot",
  "farmersdelight:cutting": "farmersdelight:cutting_board",
  "overgeared:forging": "overgeared:smithing_hammer",
  "overgeared:casting": "overgeared:casting_furnace",
  "farm_and_charm:stove": "farm_and_charm:stove",
  "farm_and_charm:pot_cooking": "farm_and_charm:cooking_pot",
  "farm_and_charm:mincer": "farm_and_charm:mincer",
  "farm_and_charm:cutting_board": "farm_and_charm:cutting_board",
  "meadow:cooking": "meadow:cooking_pot",
  "vinery:wine_fermentation": "vinery:fermentation_barrel",
  "bountifulfares:milling_recipe": "bountifulfares:gristmill",
};

const cutterLabels: Record<string, string> = {
  "minecraft:stonecutting": "Stonecutter",
  "sawmill:woodcutting": "Sawmill",
  "meadow:woodcutting": "Woodcutter",
};
const workstationNamespaces: Record<string, string> = {
  farmersdelight: "Farmer's Delight",
  farm_and_charm: "Farm & Charm",
  bountifulfares: "Bountiful Fares",
};

function workstationWords(text: string) {
  return text.replaceAll("_", " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

export function RecipeCard({ recipe, catalog, onSelect, onOpen, heading, compact, showCopy = true, onKubeJsAction, onEditRecipe }: {
  recipe: RecipeEntry;
  catalog: VisualCatalog;
  onSelect: SelectEntry;
  onOpen?: () => void;
  heading?: string;
  compact?: boolean;
  showCopy?: boolean;
  onKubeJsAction?: KubeJsAction;
  onEditRecipe?: (recipe: RecipeEntry) => void;
}) {
  const revision = useContext(AssetRevision);
  const editAnywhere = useContext(EditAnywhereContext);
  const type = recipe.type.split(":").at(-1) ?? recipe.type;
  const namespace = recipe.type.includes(":") ? recipe.type.split(":")[0] : "minecraft";
  const vanilla = namespace === "minecraft";
  const crafting = vanilla && (type === "crafting" || type.startsWith("crafting_"));
  const furnace = vanilla && ["smelting", "blasting", "smoking", "campfire_cooking"].includes(type);
  const defaultCookingTime = type === "campfire_cooking" ? 600 : type === "smelting" ? 200 : 100;
  const cookingTime = recipe.cookingTime ?? defaultCookingTime;
  const cookingSeconds = cookingTime / 20;
  const experience = recipe.experience ?? 0;
  const smithing = vanilla && type.startsWith("smithing");
  const station = type === "blasting" ? "blast_furnace" : type === "smoking" ? "smoker" : "furnace";
  const container = crafting ? "crafting_table" : furnace ? station : smithing ? "smithing" : undefined;
  const width = recipe.width ?? 3;
  const height = recipe.height ?? 3;
  const layout = recipe.grid ?? recipe.ingredients;
  const cutter = cutterLabels[recipe.type];
  const mechanical = recipe.type === "create:mechanical_crafting";
  const workstation = catalog.items.get(workstationItems[recipe.type]);
  const workstationLabel = cutter ?? (mechanical ? "Mechanical Crafter" :
    `${workstationNamespaces[namespace] ?? workstationWords(namespace)} · ${workstationWords(type)}`);
  const columns = Math.max(1, recipe.width ?? (recipe.height
    ? Math.ceil(layout.length / recipe.height) : Math.ceil(Math.sqrt(layout.length))));
  const inputs = cutter ? [recipe.ingredients[0] ?? layout.find(Boolean)] : layout;
  const cells = Array.from({ length: 9 }, (_, index) => {
    const row = Math.floor(index / 3);
    const column = index % 3;
    return row < height && column < width ? layout[row * width + column] : null;
  });
  const slots = (inputs: (RecipeIngredient | null | undefined)[], inContainer = false) => inputs.map((input, index) =>
    <Slot key={index} ingredient={input} catalog={catalog} onSelect={onSelect} inContainer={inContainer} />);
  const result = <Slot ingredient={recipe.result ? { item: recipe.result.item } : undefined} count={recipe.result?.count}
    catalog={catalog} onSelect={onSelect} inContainer={!!container} output />;
  return <article className={`recipe-card ${compact ? "compact-recipe" : ""}`}
    onContextMenu={(event) => editAnywhere?.openRecipeMenu(event, recipe)}>
    <div className="recipe-heading">
      <div>
        {onOpen ? <button className="recipe-link" onClick={onOpen}><RegistryId id={recipe.id} /></button> : <strong>{heading ?? recipe.id}</strong>}
        {container && <small>{type.replaceAll("_", " ")}</small>}
        {furnace && <small className="recipe-processing-time">
          {cookingSeconds.toFixed(1)}s · {cookingTime}t{experience > 0 && ` · ${experience} XP`}
        </small>}
      </div>
      {showCopy && !compact && <CopyKubeJs id={recipe.id} onKubeJsAction={onKubeJsAction}
        onEdit={onEditRecipe && (() => onEditRecipe(recipe))} />}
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
      <div className="workstation-badge">
        {workstation && <span className="mini-slot"><Slot item={workstation} catalog={catalog} decorative /></span>}
        {workstationLabel}
      </div>
      <div className="workstation-flow">
        <div className={mechanical ? "workstation-grid mechanical-grid" : "workstation-grid"}
          style={mechanical ? { gridTemplateColumns: `repeat(${columns}, var(--slot))` } : undefined}>
          {slots(inputs.length ? inputs : [null])}
        </div>
        <WorkstationArrow />
        {result}
      </div>
    </div>}
  </article>;
}
