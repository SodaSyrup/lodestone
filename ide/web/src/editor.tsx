import { itemRuleLists, matchObliteratorItem, type ObliteratorState, type OpenObliterator } from "./obliterator";
import { lazy, Suspense, useEffect, useState } from "react";
import type { RecipeEntry, RegistryDetail, RegistryKind, ReloadScope, BlockEntry, KubeJsReference } from "@lodestone/protocol";
import { PromptDialog, type PromptOptions } from "./prompt-dialog";
import { RegistryId, CopyKubeJs, RecipeCard, Slot, type KubeJsAction, type SelectEntry, type VisualCatalog } from "./visuals";
import { Icon, namespace, registryLabels } from "./workbench";

import { getJson } from "./compare";
import type { KubeJsFile } from "./kubejs-panel";

const CodeEditor = lazy(() => import("./code-editor"));

export const editorModes = ["Visual", "Split", "JSON"] as const;
export type EditorMode = typeof editorModes[number];

export function Scope({ scope }: { scope: ReloadScope }) {
  const names = { CLIENT_ASSETS: "Client assets", SERVER_DATA: "Server data", WORLD_RESTART: "World restart", GAME_RESTART: "Game restart" };
  return <span className={`scope scope-${scope.toLowerCase()}`}>{names[scope]}</span>;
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
  onKubeJsAction?: KubeJsAction;
  openRecipeWizard: (options: { initial?: RecipeEntry; outputItem?: string }) => void;
  obliterator: ObliteratorState;
}

function itemRuleMatches(id: string, state: ObliteratorState) {
  const { blacklisted, interactions, attacks, recipes } = matchObliteratorItem(id, state.summary?.config);
  return [blacklisted, interactions, attacks, recipes];
}

function ObliteratorBadges({ id, state }: { id: string; state: ObliteratorState }) {
  const matches = itemRuleMatches(id, state);
  if (!matches.some((rules) => rules.length)) return null;
  return <div className="obliterator-buttons">
    {itemRuleLists.map(([key, , label], index) => {
      const rules = matches[index]!;
      return rules.length > 0 && <span className="obliterator-chip" key={key}>
        {label}{rules.some((rule) => rule.startsWith("!")) && " (regex)"}
      </span>;
    })}
  </div>;
}

function ObliteratorActions({ id, state }: { id: string; state: ObliteratorState }) {
  const { summary, error, busy, toggle } = state;
  if (!summary) return null;
  const matches = itemRuleMatches(id, state);
  return <div className="obliterator-item-actions" role="group" aria-label="Item Obliterator">
    <strong>Obliterator</strong>
    <div className="obliterator-buttons">
      {itemRuleLists.map(([list, , label], index) => {
        const exact = summary.config[list].includes(id);
        const regex = matches[index]!.some((rule) => rule.startsWith("!"));
        return <button key={list} type="button" aria-pressed={exact} disabled={busy || !!summary.parseError}
          title={regex ? "A matching regex rule also applies. Edit it in the Item Obliterator sidebar." : undefined}
          onClick={() => void toggle({ list, entry: id, enabled: !exact })}>
          {index === 0 ? (exact ? "Un-obliterate" : "Obliterate") : label}
        </button>;
      })}
    </div>
    {(error || summary.parseError) && <p className="obliterator-warning" role="alert">{error ?? summary.parseError}</p>}
  </div>;
}

function ObliteratorReferences({ id, state, open }: { id: string; state: ObliteratorState; open: OpenObliterator }) {
  const { summary } = state;
  const matches = itemRuleMatches(id, state);
  if (!matches.some((rules) => rules.length)) return null;
  return <section className="inspector-section obliterator-references">
    <h2>Item Obliterator</h2>
    {itemRuleLists.map(([key, label], index) => {
      const rules = matches[index]!;
      return rules.length > 0 && <div key={key}>
        <strong>{label}</strong>
        <ul>{rules.map((rule) => <li key={rule}><code>{rule}</code></li>)}</ul>
      </div>;
    })}
    {summary?.relativePath && <button onClick={() => open(summary.relativePath!, summary.rootKind)}>Open JSON5</button>}
  </section>;
}

export function VisualEditor({ detail: { entry, tags, recipes }, kind, catalog, select, onKubeJsAction, openRecipeWizard, obliterator }: DetailProps) {
  const [prompt, setPrompt] = useState<PromptOptions>();
  const [copyStatus, setCopyStatus] = useState("");
  useEffect(() => { setCopyStatus(""); setPrompt(undefined); }, [entry.id]);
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
        <code><RegistryId id={entry.id} /></code>
        <button className="recipe-copy-id" title="Copy registry ID" onClick={async () => {
          try { await navigator.clipboard.writeText(entry.id); setCopyStatus("Copied"); }
          catch { setCopyStatus("Copy failed"); }
        }}>Copy ID</button>
        <small role="status">{copyStatus}</small>
        {item && <ObliteratorBadges id={item.id} state={obliterator} />}
      </div>
      {recipe && <CopyKubeJs key={recipe.id} id={recipe.id} onKubeJsAction={onKubeJsAction}
        onEdit={() => openRecipeWizard({ initial: recipe })} />}
      {tag?.registry === "minecraft:item" && onKubeJsAction && <button className="entry-kubejs-action" onClick={() =>
        setPrompt({ label: "Item ID", initial: tag.entries[0] ?? "minecraft:stone", action: "Add item",
          submit: id => void onKubeJsAction({ action: "add_tag", id: id.trim(), tagId: tag.id }) })}>Add item in KubeJS</button>}
      {item && <div className="kubejs-actions item-kubejs-actions" role="group" aria-label="Item actions">
        <button className="primary-button" onClick={() => openRecipeWizard({ outputItem: item.id })}>New recipe</button>
        {onKubeJsAction && <>
          <button onClick={() => void onKubeJsAction({ action: "remove_output", id: item.id })}>Remove recipes</button>
          <button onClick={() => setPrompt({ label: "Tooltip text", initial: "Custom tooltip", action: "Add tooltip",
            submit: tooltip => void onKubeJsAction({ action: "add_tooltip", id: item.id, tooltip }) })}>Add tooltip</button>
          <button onClick={() => setPrompt({ label: "Item tag ID", initial: "c:custom", action: "Add to tag",
            submit: tagId => void onKubeJsAction({ action: "add_tag", id: item.id, tagId: tagId.trim() }) })}>Add to tag</button>
          <ObliteratorActions id={item.id} state={obliterator} />
        </>}
      </div>}
    </header>
    {prompt && <PromptDialog {...prompt} close={() => setPrompt(undefined)} />}
    <section className="editor-card">
      <h2>Properties</h2>
      <dl className="properties">
        <dt>Registry ID</dt><dd><code><RegistryId id={entry.id} /></code></dd>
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
          <RecipeCard key={entryRecipe.id} recipe={entryRecipe} catalog={catalog} onSelect={select} onKubeJsAction={onKubeJsAction}
          onEditRecipe={(initial) => openRecipeWizard({ initial })}
            onOpen={() => select("recipes", entryRecipe.id)} />)}</div>
        : <p>No crafting recipes produce this item.</p>}
    </section>}
    {item && usedIn.length > 0 && <section className="editor-card">
      <h2>Used In ({usedIn.length})</h2>
      <div className="recipe-list">{usedIn.map((entryRecipe) =>
        <RecipeCard key={entryRecipe.id} recipe={entryRecipe} catalog={catalog} onSelect={select} onKubeJsAction={onKubeJsAction}
          onEditRecipe={(initial) => openRecipeWizard({ initial })}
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

function KubeJsReferences({ id, revision, open }: { id: string; revision: string; open: (file: KubeJsFile) => void }) {
  const [references, setReferences] = useState<KubeJsReference[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setReferences(undefined);
    setError("");
    void getJson<{ references: KubeJsReference[] }>(
      `/api/kubejs/references?${new URLSearchParams({ id })}`, controller.signal,
    ).then((result) => {
      if (!controller.signal.aborted) setReferences(result.references);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError((failure as Error).message);
    });
    return () => controller.abort();
  }, [id, revision]);

  return <section className="inspector-section">
    <h2>KubeJS Scripts {references && <span>{references.length}</span>}</h2>
    {references?.map((reference) => <button className="reference-link kubejs-reference"
      key={`${reference.root}/${reference.relativePath}:${reference.line}`} title={reference.relativePath}
      onClick={() => open(reference)}>
      <code>{reference.relativePath.split("/").at(-1)}:{reference.line}</code>
      <code className="kubejs-preview">{reference.preview}</code>
    </button>)}
    {error ? <p role="alert">{error}</p> : !references ? <p role="status">Loading scripts…</p>
      : !references.length && <p>No script references.</p>}
  </section>;
}

export function Inspector({ detail: { entry, tags, recipes }, kind, catalog, select, onKubeJsAction, openRecipeWizard, openKubeJsFile, kubeJsRevision, obliterator, openObliterator }: DetailProps & {
  openObliterator: OpenObliterator;
  openKubeJsFile: (file: KubeJsFile) => void;
  kubeJsRevision: string;
}) {
  const item = "name" in entry ? entry : undefined;
  const craftedBy = item ? recipes.filter((recipe) => recipe.result?.item === item.id) : [];
  const usedIn = item ? recipes.filter((recipe) => (recipe.grid ?? recipe.ingredients).some((ingredient) =>
    ingredient && ("item" in ingredient ? ingredient.item === item.id : tags.some((tag) => tag.id === ingredient.tag)))) : recipes;
  const scope = kind === "items" ? undefined : "SERVER_DATA";

  return <>
    <section className="inspector-section">
      <h2>Metadata</h2>
      <dl className="metadata">
        <dt>Registry ID</dt><dd><code><RegistryId id={entry.id} /></code></dd>
        <dt>Mod namespace</dt><dd><code>{namespace(entry.id)}</code></dd>
        {item?.modId && item.modId !== namespace(entry.id) && <><dt>Mod ID</dt><dd><code>{item.modId}</code></dd></>}
        {scope && <><dt>Applies after</dt><dd><Scope scope={scope} /></dd></>}
      </dl>
    </section>
    {item && <ObliteratorReferences id={item.id} state={obliterator} open={openObliterator} />}
    <KubeJsReferences key={entry.id} id={entry.id} open={openKubeJsFile} revision={kubeJsRevision} />
    <section className="inspector-section">
      <h2>Related Tags <span>{tags.length}</span></h2>
      {tags.map((tag) => <button className="reference-link" key={`${tag.registry}|${tag.id}`}
        onClick={() => select("tags", tag.id, tag.registry)}><Icon name="tags" /><code><RegistryId id={tag.id} /></code></button>)}
      {!tags.length && <p>No related tags.</p>}
    </section>
    <section className="inspector-section">
      <h2>Used In <span>{usedIn.length}</span></h2>
      {usedIn.map((recipe) => <RecipeCard key={recipe.id} recipe={recipe} catalog={catalog} onSelect={select} onKubeJsAction={onKubeJsAction}
          onEditRecipe={(initial) => openRecipeWizard({ initial })}
        onOpen={() => select("recipes", recipe.id)} compact />)}
      {!usedIn.length && <p>No recipes.</p>}
    </section>
    {item && <section className="inspector-section">
      <h2>Crafted By <span>{craftedBy.length}</span></h2>
      {craftedBy.map((recipe) => <RecipeCard key={recipe.id} recipe={recipe} catalog={catalog} onSelect={select} onKubeJsAction={onKubeJsAction}
          onEditRecipe={(initial) => openRecipeWizard({ initial })}
        onOpen={() => select("recipes", recipe.id)} compact />)}
      {!craftedBy.length && <p>No recipes.</p>}
    </section>}
  </>;
}
