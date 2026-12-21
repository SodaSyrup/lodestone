import { lazy, Suspense, useState } from "react";
import type { RegistryDetail, RegistryKind, ReloadScope, BlockEntry } from "@lodestone/protocol";
import { CopyKubeJs, RecipeCard, Slot, type SelectEntry, type VisualCatalog } from "./visuals";
import { Icon, namespace, registryLabels } from "./workbench";

const CodeEditor = lazy(() => import("./code-editor"));

export const editorModes = ["Visual", "Split", "JSON"] as const;
export type EditorMode = typeof editorModes[number];

export function Scope({ scope }: { scope: ReloadScope }) {
  return <span className={`scope scope-${scope.toLowerCase()}`}>{scope}</span>;
}

export function JsonPane({ entry }: { entry: RegistryDetail["entry"] | BlockEntry }) {
  const [copyStatus, setCopyStatus] = useState("");
  const raw = JSON.stringify(entry, null, 2);
  return <section className="json-pane" aria-label="JSON">
    <div className="pane-heading"><span>JSON</span><span className="copy-status" role="status">{copyStatus}</span>
      <button onClick={async () => {
        try {
          await navigator.clipboard.writeText(raw);
          setCopyStatus("Copied.");
        } catch {
          setCopyStatus("Select the JSON to copy it.");
        }
      }}>Copy</button>
    </div>
    <Suspense fallback={<p role="status">Loading editor…</p>}>
      <CodeEditor name="Snapshot.json" content={raw} />
    </Suspense>
  </section>;
}

interface DetailProps {
  detail: RegistryDetail;
  kind: RegistryKind;
  catalog: VisualCatalog;
  select: SelectEntry;
}

export function VisualEditor({ detail: { entry, tags, recipes }, kind, catalog, select }: DetailProps) {
  const recipe = "type" in entry ? entry : undefined;
  const item = "name" in entry ? entry : undefined;
  const tag = "entries" in entry ? entry : undefined;
  const output = recipe?.result && catalog.items.get(recipe.result.item);
  const craftedBy = item ? recipes.filter((entryRecipe) => entryRecipe.result?.item === item.id) : [];
  const usedIn = item ? recipes.filter((entryRecipe) => (entryRecipe.grid ?? entryRecipe.ingredients).some((ingredient) =>
    ingredient && ("item" in ingredient ? ingredient.item === item.id : tags.some((entryTag) => entryTag.id === ingredient.tag)))) : [];
  return <div className="visual-editor">
    <header className="entry-heading">
      {item || recipe ? <Slot item={item} ingredient={recipe?.result ? { item: recipe.result.item } : undefined}
        catalog={catalog} onSelect={recipe ? select : undefined} /> : <div className="hero-icon"><Icon name={kind} /></div>}
      <div>
        <div className="eyebrow">{registryLabels[kind]}</div>
        <h1>{item?.name ?? output?.name ?? entry.id}</h1>
        <code>{entry.id}</code>
      </div>
      {recipe && <CopyKubeJs key={recipe.id} id={recipe.id} />}
    </header>
    <section className="editor-card">
      <h2>Properties</h2>
      <dl className="properties">
        <dt>Registry ID</dt><dd><code>{entry.id}</code></dd>
        {item && <><dt>Max stack size</dt><dd>{item.maxStackSize}</dd></>}
        {tag && <><dt>Registry</dt><dd><code>{tag.registry}</code></dd><dt>Members</dt><dd>{tag.entries.length}</dd></>}
        {recipe && <><dt>Recipe type</dt><dd><code>{recipe.type}</code></dd>
          <dt>Result</dt><dd>{recipe.result ? <><code>{recipe.result.item}</code> × {recipe.result.count}</> : "No fixed result"}</dd>
          <dt>Ingredients</dt><dd>{recipe.ingredients.length}</dd></>}
      </dl>
      {item?.tooltip?.map((line, index) => <p key={index} className="item-lore">{line}</p>)}
    </section>
    {item && <section className="editor-card">
      <h2>Recipes ({craftedBy.length})</h2>
      {craftedBy.length
        ? <div className="recipe-list">{craftedBy.map((entryRecipe) =>
          <RecipeCard key={entryRecipe.id} recipe={entryRecipe} catalog={catalog} onSelect={select}
            onOpen={() => select("recipes", entryRecipe.id)} />)}</div>
        : <p>No crafting recipes produce this item.</p>}
    </section>}
    {item && usedIn.length > 0 && <section className="editor-card">
      <h2>Used In ({usedIn.length})</h2>
      <div className="recipe-list">{usedIn.map((entryRecipe) =>
        <RecipeCard key={entryRecipe.id} recipe={entryRecipe} catalog={catalog} onSelect={select}
          onOpen={() => select("recipes", entryRecipe.id)} />)}</div>
    </section>}
    {recipe && <RecipeCard recipe={recipe} catalog={catalog} onSelect={select} heading="Recipe layout" showCopy={false} />}
    {tag && <section className="editor-card">
      <h2>Members</h2>
      {tag.registry === "minecraft:item"
        ? <div className="slot-list">{tag.entries.map((id) =>
          <Slot key={id} ingredient={{ item: id }} catalog={catalog} onSelect={select} />)}</div>
        : <ul>{tag.entries.map((id) => <li key={id}><code>{id}</code></li>)}</ul>}
      {!tag.entries.length && <p>No members.</p>}
    </section>}
  </div>;
}

export function Inspector({ detail: { entry, tags, recipes }, kind, catalog, select }: DetailProps) {
  const item = "name" in entry ? entry : undefined;
  const craftedBy = item ? recipes.filter((recipe) => recipe.result?.item === item.id) : [];
  const usedIn = item ? recipes.filter((recipe) => (recipe.grid ?? recipe.ingredients).some((ingredient) =>
    ingredient && ("item" in ingredient ? ingredient.item === item.id : tags.some((tag) => tag.id === ingredient.tag)))) : recipes;
  const scope = kind === "items" ? undefined : "SERVER_DATA";

  return <>
    <section className="inspector-section">
      <h2>Metadata</h2>
      <dl className="metadata">
        <dt>Registry ID</dt><dd><code>{entry.id}</code></dd>
        <dt>Mod namespace</dt><dd><code>{namespace(entry.id)}</code></dd>
        {item?.modId && item.modId !== namespace(entry.id) && <><dt>Mod ID</dt><dd><code>{item.modId}</code></dd></>}
        <dt>Reload scope</dt><dd>{scope ? <Scope scope={scope} /> : "Unavailable"}</dd>
      </dl>
    </section>
    <section className="inspector-section">
      <h2>Related Tags <span>{tags.length}</span></h2>
      {tags.map((tag) => <button className="reference-link" key={`${tag.registry}|${tag.id}`}
        onClick={() => select("tags", tag.id, tag.registry)}><Icon name="tags" /><code>{tag.id}</code></button>)}
      {!tags.length && <p>No related tags.</p>}
    </section>
    <section className="inspector-section">
      <h2>Used In <span>{usedIn.length}</span></h2>
      {usedIn.map((recipe) => <RecipeCard key={recipe.id} recipe={recipe} catalog={catalog} onSelect={select}
        onOpen={() => select("recipes", recipe.id)} compact />)}
      {!usedIn.length && <p>No recipes.</p>}
    </section>
    {item && <section className="inspector-section">
      <h2>Crafted By <span>{craftedBy.length}</span></h2>
      {craftedBy.map((recipe) => <RecipeCard key={recipe.id} recipe={recipe} catalog={catalog} onSelect={select}
        onOpen={() => select("recipes", recipe.id)} compact />)}
      {!craftedBy.length && <p>No recipes.</p>}
    </section>}
  </>;
}
