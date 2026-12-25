import { createContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { RecipeEntry, Snapshot } from "@lodestone/protocol";
import { matchObliteratorItem, type ObliteratorState } from "./obliterator";
import { PromptDialog } from "./prompt-dialog";
import { Slot, type VisualCatalog } from "./visuals";

export const EditAnywhereContext = createContext<{
  openItemMenu: (event: MouseEvent, itemId: string) => void;
  openRecipeMenu: (event: MouseEvent, recipe: RecipeEntry) => void;
} | null>(null);

export type EditAnywhereTarget = { x: number; y: number } &
  ({ itemId: string } | { recipe: RecipeEntry });

interface MenuProps {
  target: EditAnywhereTarget;
  close: () => void;
  catalog: VisualCatalog;
  snapshot?: Snapshot;
  obliterator: ObliteratorState;
  writable: boolean;
  inspectItem: (id: string) => void;
  newRecipe: (id: string) => void;
  addTooltip: (id: string, tooltip: string) => Promise<void>;
  viewProgression: (id: string) => void;
  editRecipe: (recipe: RecipeEntry) => void;
  removeRecipe: (id: string) => Promise<void>;
  inspectRecipe: (id: string) => void;
  report: (message: string) => void;
}

export function EditAnywhereMenu(props: MenuProps) {
  const [tooltipItem, setTooltipItem] = useState<string>();
  if (tooltipItem) return <PromptDialog label="Tooltip text" initial="Custom tooltip" action="Add tooltip"
    close={props.close} submit={value => void props.addTooltip(tooltipItem, value).catch(error => props.report(error.message))} />;
  return <ActionMenu {...props} promptTooltip={setTooltipItem} />;
}

function ActionMenu(props: MenuProps & { promptTooltip: (id: string) => void }) {
  const { target, close, catalog, snapshot, obliterator, writable, report } = props;
  const menu = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;

  useLayoutEffect(() => {
    const previous = document.activeElement;
    const element = menu.current!;
    const margin = 8;
    element.style.left = `${Math.max(margin, Math.min(target.x, window.innerWidth - element.offsetWidth - margin))}px`;
    element.style.top = `${Math.max(margin, Math.min(target.y, window.innerHeight - element.offsetHeight - margin))}px`;
    element.querySelector("button")?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && element.contains(document.activeElement)) previous.focus({ preventScroll: true });
    };
  }, [target]);

  useEffect(() => {
    function outside(event: PointerEvent) {
      if (!menu.current?.contains(event.target as Node)) closeRef.current();
    }
    function keydown(event: KeyboardEvent) {
      if (event.key === "Escape") closeRef.current();
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const buttons = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
      if (!buttons.length) return;
      event.preventDefault();
      if (event.key === "Home") return buttons[0]?.focus();
      if (event.key === "End") return buttons.at(-1)?.focus();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const current = buttons.findIndex((button) => button === document.activeElement);
      buttons[(current + direction + buttons.length) % buttons.length]?.focus();
    }
    function scrolled(event: Event) {
      if (event.target !== menu.current) closeRef.current();
    }
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", keydown);
    window.addEventListener("scroll", scrolled, true);
    const resize = () => closeRef.current();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", resize);
    };
  }, []);

  function action(label: string, run: () => void | Promise<void>, disabled = false, checked?: boolean) {
    return <button type="button" role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={checked} disabled={disabled} onClick={async () => {
        close();
        try { await run(); }
        catch (error) { report((error as Error).message); }
      }}>
      {label}{checked && <span aria-hidden="true">✓</span>}
    </button>;
  }

  let content: ReactNode;
  if ("itemId" in target) {
    const { itemId } = target;
    const item = catalog.items.get(itemId);
    const matches = matchObliteratorItem(itemId, obliterator.summary?.config);
    const blacklisted = matches.blacklisted.length > 0;
    const tags = new Set(catalog.memberships.get(itemId));
    let craftedBy = 0;
    let usedIn = 0;
    for (const recipe of snapshot?.recipes ?? []) {
      if (recipe.result?.item === itemId) craftedBy++;
      if ((recipe.grid ?? recipe.ingredients).some((ingredient) =>
        ingredient && ("item" in ingredient ? ingredient.item === itemId : tags.has(ingredient.tag)))) usedIn++;
    }
    function rule(list: "blacklisted_items" | "only_disable_recipes" | "only_disable_interactions" | "only_disable_attacks",
      label: string, matches: string[], checkbox = false) {
      const enabled = matches.length > 0;
      const patternMatch = matches.some((rule) => rule !== itemId);
      return <div title={patternMatch ? "Edit the matching pattern in Item Obliterator." : undefined}>
        {action(label, async () => {
          if (!await obliterator.toggle({ list, entry: itemId, enabled: !enabled })) {
            obliterator.refresh();
            report("Could not sync the Item Obliterator rule. Check the Item Obliterator panel.");
          }
        }, !writable || obliterator.busy || patternMatch, checkbox ? enabled : undefined)}
      </div>;
    }
    content = <>
      <header className="edit-anywhere-heading">
        <Slot catalog={catalog} ingredient={{ item: itemId }} decorative />
        <div><strong>{item?.name ?? itemId}</strong>
          <small>Crafted by {craftedBy} · Used in {usedIn} recipes</small>
          {blacklisted && <span className="obliterator-chip">Obliterated</span>}
        </div>
      </header>
      {action("Inspect Item", () => props.inspectItem(itemId))}
      {action("+ New Recipe (Visual Wizard)", () => props.newRecipe(itemId), !writable)}
      {rule("blacklisted_items", blacklisted ? "Restore Item" : "Obliterate Item", matches.blacklisted)}
      {rule("only_disable_recipes", "Disable Recipes Only", matches.recipes, true)}
      {rule("only_disable_interactions", "Disable Interactions", matches.interactions, true)}
      {rule("only_disable_attacks", "Disable Attacks", matches.attacks, true)}
      <button type="button" role="menuitem" disabled={!writable}
        onClick={() => props.promptTooltip(itemId)}>Add Tooltip in KubeJS</button>
      {action("View in Progression Tree", () => props.viewProgression(itemId))}
      {action("Copy Registry ID", () => navigator.clipboard.writeText(itemId))}
    </>;
  } else {
    const { recipe } = target;
    content = <>
      <header className="edit-anywhere-heading"><div><strong>{recipe.id}</strong><small>{recipe.type}</small></div></header>
      {action("Edit in Visual Wizard", () => props.editRecipe(recipe), !writable)}
      {action("Remove in KubeJS", () => props.removeRecipe(recipe.id), !writable)}
      {action("Copy KubeJS Removal", () => navigator.clipboard.writeText(`event.remove({ id: ${JSON.stringify(recipe.id)} })`))}
      {action("Inspect Recipe", () => props.inspectRecipe(recipe.id))}
    </>;
  }

  return createPortal(<div ref={menu} className="edit-anywhere-menu" role="menu"
    aria-label={"itemId" in target ? "Item actions" : "Recipe actions"}>{content}</div>, document.body);
}
