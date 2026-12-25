import { fileSource, serverOnly, TargetPathBadge } from "./target-badge";
import { useContext, useId, useMemo, useRef, useState } from "react";
import type { KubeJsRecipeWriteRequest, KubeJsRecipeWriteResult, KubeJsSummary, RecipeEntry, RecipeIngredient, Snapshot } from "@lodestone/protocol";
import { postJson } from "./api";
import type { KubeJsFile } from "./kubejs-panel";
import { AssetRevision, Slot, WorkstationArrow, type VisualCatalog } from "./visuals";

const modes = {
  shaped: "Shaped", shapeless: "Shapeless", cooking: "Cooking",
  smithing: "Smithing", stonecutting: "Stonecutting", replace: "Replace",
} as const;
type Mode = keyof typeof modes;
const cooking = {
  smelting: { label: "Smelting", method: "smelting", ticks: 200, station: "furnace" },
  blasting: { label: "Blasting", method: "blasting", ticks: 100, station: "blast_furnace" },
  smoking: { label: "Smoking", method: "smoking", ticks: 100, station: "smoker" },
  campfire_cooking: { label: "Campfire", method: "campfireCooking", ticks: 600, station: "furnace" },
} as const;
type CookingType = keyof typeof cooking;
type Cell = RecipeIngredient | null;
type PickerFilter = "All" | "Items" | "#Tags";

function startingMode(recipe?: RecipeEntry): Mode | undefined {
  const type = recipe?.type.replace(/^minecraft:/, "");
  if (type && Object.hasOwn(cooking, type)) return "cooking";
  if (type === "smithing" || type === "smithing_transform") return "smithing";
  if (type === "stonecutting") return "stonecutting";
  if (type === "crafting") return recipe?.grid ? "shaped" : "shapeless";
  if (type === "crafting_shaped") return "shaped";
  if (type === "crafting_shapeless") return "shapeless";
}

function startingInputs(recipe?: RecipeEntry): Cell[] {
  const grid = recipe?.grid;
  if (!grid) return Array.from({ length: 9 }, (_, index) => recipe?.ingredients[index] ?? null);
  const width = recipe.width ?? 3;
  const height = recipe.height ?? Math.ceil(grid.length / width);
  return Array.from({ length: 9 }, (_, index) => {
    const row = Math.floor(index / 3);
    const column = index % 3;
    return row < height && column < width ? grid[row * width + column] ?? null : null;
  });
}

function ingredientId(value: RecipeIngredient) {
  return "item" in value ? value.item : `#${value.tag.replace(/^#/, "")}`;
}

function quote(value: string) {
  return `'${JSON.stringify(value).slice(1, -1).replace(/['\u2028\u2029]/g, (char) =>
    char === "'" ? "\\'" : char === "\u2028" ? "\\u2028" : "\\u2029")}'`;
}

function shapedArguments(inputs: Cell[]) {
  const occupied = inputs.flatMap((item, index) => item ? [index] : []);
  const rows = occupied.map((index) => Math.floor(index / 3));
  const columns = occupied.map((index) => index % 3);
  const letters = new Map<string, string>();
  const pattern = [];
  for (let row = Math.min(...rows); row <= Math.max(...rows); row++) {
    let line = "";
    for (let column = Math.min(...columns); column <= Math.max(...columns); column++) {
      const item = inputs[row * 3 + column];
      if (!item) {
        line += " ";
        continue;
      }
      const id = ingredientId(item);
      const letter = letters.get(id) ?? "ABCDEFGHI"[letters.size];
      letters.set(id, letter);
      line += letter;
    }
    pattern.push(quote(line));
  }
  const keys = [...letters].map(([id, letter]) => `${letter}: ${quote(id)}`);
  return `[${pattern.join(", ")}], { ${keys.join(", ")} }`;
}

function replacementFilter(value: string) {
  if (!value.trim()) return "{}";
  const match = /^(mod|type)\s*:\s*([a-z0-9_.\-/]+(?::[a-z0-9_.\-/]+)?)$/.exec(value.trim());
  return match ? `{ ${match[1]}: ${quote(match[2])} }` : undefined;
}

interface WizardProps {
  catalog: VisualCatalog;
  snapshot?: Snapshot;
  separateInstance: boolean;
  kubeJs?: KubeJsSummary;
  initial?: RecipeEntry;
  outputItem?: string;
  onSaved: (result: KubeJsRecipeWriteResult) => void;
  openScript: (file: KubeJsFile) => void;
}

export function RecipeWizard({ separateInstance, catalog, snapshot, kubeJs, initial, outputItem, onSaved, openScript }: WizardProps) {
  const revision = useContext(AssetRevision);
  const id = useId();
  const initialMode = startingMode(initial);
  const [mode, setMode] = useState<Mode>(initialMode ?? "shaped");
  const [inputs, setInputs] = useState(() => startingInputs(initialMode ? initial : undefined));
  const [output, setOutput] = useState<Cell>(() => {
    const item = initial?.result?.item ?? outputItem;
    return item && item !== "minecraft:air" ? { item } : null;
  });
  const [count, setCount] = useState(String(initial?.result?.count || 1));
  const [cookingType, setCookingType] = useState<CookingType>(() => {
    const type = initial?.type.replace(/^minecraft:/, "");
    return type && Object.hasOwn(cooking, type) ? type as CookingType : "smelting";
  });
  const [ticks, setTicks] = useState(initial?.cookingTime?.toString() ?? null);
  const [xp, setXp] = useState(String(initial?.experience ?? 0));
  const [direction, setDirection] = useState<"Input" | "Output">("Input");
  const [find, setFind] = useState<Cell>(null);
  const [replacement, setReplacement] = useState<Cell>(null);
  const [filter, setFilter] = useState("");
  const [removeOriginal, setRemoveOriginal] = useState(!!initial);
  const [scriptName, setScriptName] = useState("recipes.js");
  const [picker, setPicker] = useState<{ label: string; set: (value: Cell) => void; tags: boolean }>();
  const [query, setQuery] = useState("");
  const [pickerFilter, setPickerFilter] = useState<PickerFilter>("All");
  const pickerButton = useRef<HTMLButtonElement>(null);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [saved, setSaved] = useState<KubeJsRecipeWriteResult>();

  const station = cooking[cookingType];
  const time = ticks ?? String(station.ticks);
  const amount = Number(count);
  const countValid = Number.isInteger(amount) && amount >= 1 && amount <= 64;
  const timeValid = Number.isInteger(Number(time)) && Number(time) >= 1 && Number(time) <= 2147483647;
  const xpValid = xp.trim() !== "" && Number.isFinite(Number(xp)) && Number(xp) >= 0;
  const recipeFilter = replacementFilter(filter);
  const usedInputs = inputs.filter((item): item is RecipeIngredient => !!item);

  let statement: string | undefined;
  if (mode === "replace") {
    if (find && replacement && recipeFilter) {
      statement = `event.replace${direction}(${recipeFilter}, ${quote(ingredientId(find))}, ${quote(ingredientId(replacement))})`;
    }
  } else if (output && countValid) {
    const item = quote(ingredientId(output));
    const out = amount > 1 ? `Item.of(${item}, ${amount})` : item;
    if (mode === "shaped" && usedInputs.length) {
      statement = `event.shaped(${out}, ${shapedArguments(inputs)})`;
    } else if (mode === "shapeless" && usedInputs.length) {
      statement = `event.shapeless(${out}, [${usedInputs.map((input) => quote(ingredientId(input))).join(", ")}])`;
    } else if (mode === "smithing" && inputs[0] && inputs[1] && inputs[2]) {
      const ingredients = [inputs[0], inputs[1], inputs[2]].map((input) => quote(ingredientId(input)));
      statement = `event.smithing(${out}, ${ingredients.join(", ")})`;
    } else if (mode === "stonecutting" && inputs[0]) {
      statement = `event.stonecutting(${out}, ${quote(ingredientId(inputs[0]))})`;
    } else if (mode === "cooking" && inputs[0] && timeValid && xpValid) {
      statement = `event.${station.method}(${out}, ${quote(ingredientId(inputs[0]))})`;
      if (Number(xp) > 0) statement += `.xp(${Number(xp)})`;
      if (Number(time) !== station.ticks) statement += `.cookingTime(${Number(time)})`;
    }
  }
  const statements = statement ? [
    ...(initial && removeOriginal && mode !== "replace" ? [`event.remove({ id: ${quote(initial.id)} })`] : []),
    statement,
  ] : [];
  const preview = statements.join("\n");
  const hint = mode === "replace" ? "Select both items and check the recipe filter."
    : !countValid ? "Enter a whole output count from 1 to 64."
    : mode === "cooking" && !timeValid ? "Enter a whole cooking time from 1 to 2147483647 ticks."
    : mode === "cooking" && !xpValid ? "Enter zero or more XP."
    : mode === "smithing" ? "Select a template, base, addition and output."
    : "Select at least one input and an output.";

  const matches = useMemo(() => {
    if (!picker) return [];
    const search = query.trim().toLowerCase();
    const rows: { name: string; id: string; value: RecipeIngredient }[] = [];
    if (picker.tags && pickerFilter !== "Items") {
      for (const tag of snapshot?.tags ?? catalog.tags.values()) {
        const id = `#${tag.id}`;
        if (tag.registry === "minecraft:item" && id.includes(search)) {
          rows.push({ name: tag.id.split(":").at(-1)!, id, value: { tag: tag.id } });
        }
        if (rows.length === (pickerFilter === "All" ? 30 : 100)) break;
      }
    }
    if (pickerFilter !== "#Tags") {
      const items = [];
      for (const item of snapshot?.items ?? catalog.items.values()) {
        if (item.id !== "minecraft:air" && (item.id.includes(search) || item.name.toLowerCase().includes(search))) {
          items.push({ name: item.name, id: item.id, value: { item: item.id } });
        }
        if (items.length + rows.length === 100) break;
      }
      return [...items, ...rows];
    }
    return rows;
  }, [catalog, picker, pickerFilter, query, snapshot]);

  const scripts = kubeJs?.scripts.filter((script) => script.bucket === "server_scripts") ?? [];
  const selectedScript = scripts.find(({ root, relativePath }) => scriptName === `${root}: ${relativePath}`);
  const filename = (scriptName.trim() || "recipes.js").replace(/\.js$/i, "") + ".js";
  const existing = selectedScript ?? scripts.find(script => script.relativePath.endsWith(`/kubejs/server_scripts/${filename}`)
    || script.relativePath === `kubejs/server_scripts/${filename}`);
  const target = existing ?? kubeJs?.recipeTarget;
  const targetPath = target && ("relativePath" in target ? target.relativePath : `${target.folder}/server_scripts/${filename}`);
  const crafting = mode === "shaped" || mode === "shapeless";
  const container = crafting ? "crafting_table" : mode === "cooking" ? station.station : mode === "smithing" ? "smithing" : undefined;

  function closePicker() {
    setPicker(undefined);
    pickerButton.current?.focus();
  }

  function cell(label: string, value: Cell, set: (value: Cell) => void, options?: { output?: boolean; count?: number; tags?: boolean }) {
    return <button type="button" className={`mc-slot${options?.output ? " slot-output" : ""}`}
      aria-label={`${label}: ${value ? ingredientId(value) : "Empty"}`}
      aria-expanded={picker?.label === label} aria-controls={picker?.label === label ? `${id}-picker` : undefined}
      title={label} onClick={(event) => {
        if (picker?.label === label) {
          closePicker();
          return;
        }
        pickerButton.current = event.currentTarget;
        setQuery("");
        setPickerFilter("All");
        setPicker({ label, set, tags: options?.tags ?? true });
      }} onContextMenu={(event) => {
        event.preventDefault();
        set(null);
        if (picker?.label === label) closePicker();
      }}>
      <Slot catalog={catalog} ingredient={value} count={options?.count} decorative inContainer={!!container} />
    </button>;
  }

  function inputCell(index: number, label: string) {
    return cell(label, inputs[index], (value) => setInputs((previous) =>
      previous.map((item, slot) => slot === index ? value : item)));
  }

  async function save() {
    if (saving.current || !statements.length) return;
    saving.current = true;
    setBusy(true);
    setSaved(undefined);
    setError("");
    try {
      const request: KubeJsRecipeWriteRequest = selectedScript
        ? { root: selectedScript.root, relativePath: selectedScript.relativePath, statements }
        : { scriptName: scriptName.trim() || undefined, statements };
      const result = await postJson<KubeJsRecipeWriteResult>("/api/kubejs/recipe", request);
      setSaved(result);
      onSaved(result);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const outputSlot = cell("Output", output, setOutput, {
    output: true, count: countValid ? amount : undefined, tags: false,
  });
  return <section className="recipe-wizard" aria-label="Visual recipe editor">
    <div className="pills recipe-wizard-controls" role="group" aria-label="Recipe mode">
      {(Object.keys(modes) as Mode[]).map((value) => <button key={value} aria-pressed={mode === value} onClick={() => {
        setMode(value);
        setPicker(undefined);
      }}>{modes[value]}</button>)}
    </div>
    {initial && !initialMode && <p>Choose a mode and set the inputs to convert this {initial.type} recipe.</p>}
    {mode === "cooking" && <div className="pills recipe-wizard-controls" role="group" aria-label="Cooking method">
      {(Object.keys(cooking) as CookingType[]).map((value) => <button key={value} aria-pressed={cookingType === value}
        onClick={() => { setCookingType(value); setTicks(null); }}>{cooking[value].label}</button>)}
    </div>}
    {mode === "replace" && <div className="pills recipe-wizard-controls" role="group" aria-label="Replacement direction">
      {(["Input", "Output"] as const).map((value) => <button key={value} aria-pressed={direction === value}
        onClick={() => {
          setDirection(value);
          setPicker(undefined);
          if (value === "Output" && replacement && "tag" in replacement) setReplacement(null);
        }}>Replace {value}</button>)}
    </div>}
    {container ? <div className={`mc-crafting-gui recipe-container ${crafting ? "crafting" : mode === "smithing" ? "smithing" : "furnace"}-container`}
      style={{ backgroundImage: `url("/api/texture?${new URLSearchParams({ path: `minecraft:gui/container/${container}`, v: revision })}")` }}>
      <div className="container-inputs">
        {crafting ? inputs.map((_, index) => <span key={index}>{inputCell(index, `Input ${index + 1}`)}</span>) :
          mode === "smithing" ? ["Template", "Base", "Addition"].map((label, index) =>
            <span key={label}>{inputCell(index, label)}</span>) : inputCell(0, "Input")}
      </div>
      <span className="recipe-wizard-arrow" aria-hidden="true">→</span>
      {outputSlot}
    </div> : <div className="workstation-layout recipe-wizard-flow">
      <span>{mode === "replace" ? "Find" : "Input"}
        {mode === "replace" ? cell("Find", find, setFind) : inputCell(0, "Input")}
      </span>
      <WorkstationArrow />
      <span>{mode === "replace" ? "Replace With" : "Output"}
        {mode === "replace" ? cell("Replace With", replacement, setReplacement, { tags: direction === "Input" }) : outputSlot}
      </span>
    </div>}
    {picker && <div id={`${id}-picker`} className="recipe-picker" role="group" aria-label={`Pick ${picker.label}`}
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); closePicker(); } }}>
      <input key={picker.label} autoFocus type="search" aria-label="Search items and tags"
        placeholder={picker.tags ? "Search items or #tags" : "Search items"} value={query} onChange={(event) => setQuery(event.target.value)} />
      <div className="pills recipe-picker-filters" role="group" aria-label="Picker filter">
        {picker.tags && (["All", "Items", "#Tags"] as const).map((value) => <button key={value}
          aria-pressed={pickerFilter === value} onClick={() => setPickerFilter(value)}>{value}</button>)}
        <button onClick={() => { picker.set(null); closePicker(); }}>Clear Slot</button>
      </div>
      <ul className="recipe-picker-results">
        {matches.map(({ name, id, value }) => <li key={id}><button onClick={() => { picker.set(value); closePicker(); }}>
          <Slot ingredient={value} catalog={catalog} decorative />
          <span><strong>{name}</strong><code>{id}</code></span>
        </button></li>)}
      </ul>
      {!matches.length && <p>No matches.</p>}
    </div>}
    <div className="recipe-wizard-controls recipe-wizard-fields">
      {mode !== "replace" && <label>Output count
        <input type="number" min="1" max="64" value={count} aria-invalid={!countValid}
          onChange={(event) => setCount(event.target.value)} />
      </label>}
      {mode === "cooking" && <>
        <label>Cooking time (ticks)
          <input type="number" min="1" max="2147483647" value={time} aria-invalid={!timeValid}
            onChange={(event) => setTicks(event.target.value)} />
          {timeValid && <small>{Number(time) / 20} seconds</small>}
        </label>
        <label>XP
          <input type="number" min="0" step="any" value={xp} aria-invalid={!xpValid} onChange={(event) => setXp(event.target.value)} />
        </label>
      </>}
      {mode === "replace" && <label>Recipe filter
        <input value={filter} placeholder="mod: create or type: minecraft:crafting" aria-invalid={!recipeFilter}
          onChange={(event) => setFilter(event.target.value)} />
        {!recipeFilter && <small>Enter a mod or recipe type. Leave blank for all recipes.</small>}
      </label>}
      {initial && mode !== "replace" && <label className="recipe-wizard-check">
        <input type="checkbox" checked={removeOriginal} onChange={(event) => setRemoveOriginal(event.target.checked)} />
        Replace original recipe
      </label>}
    </div>
    <div className="recipe-wizard-preview">
      <div className="recipe-wizard-controls">
        <strong>KubeJS preview</strong>
        <button disabled={!preview} aria-describedby={!preview ? `${id}-hint` : undefined} onClick={async () => {
          try {
            await navigator.clipboard.writeText(preview);
            setCopyStatus("Code copied.");
          } catch {
            setCopyStatus("Could not copy code.");
          }
        }}>Copy Code</button>
        <span role="status">{copyStatus}</span>
      </div>
      <pre id={`${id}-hint`}><code>{preview || hint}</code></pre>
    </div>
    <div className="recipe-wizard-controls recipe-wizard-save">
      <label>Target script
        <input value={scriptName} placeholder="recipes.js" list={`${id}-scripts`}
          onChange={(event) => setScriptName(event.target.value)} />
      </label>
      <datalist id={`${id}-scripts`}>{scripts.map(({ root, relativePath, overrideSide }) =>
        <option key={`${root}:${relativePath}`} value={`${root}: ${relativePath}`} label={overrideSide ?? root} />)}</datalist>
      {target && targetPath && <TargetPathBadge source={fileSource(targetPath, target.root === "instance")}
        path={targetPath} mirrored={separateInstance && target.root === "pack" && !serverOnly(targetPath)} />}
      <button className="primary-button" disabled={busy || !preview} aria-describedby={!preview ? `${id}-hint` : undefined}
        onClick={() => void save()}>{busy ? "Saving..." : "Add to KubeJS script"}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {saved && <div className="recipe-wizard-controls" role="status">
      <span>Saved to {saved.relativePath} at line {saved.line}.{saved.reloaded && " Reload complete."}</span>
      <button onClick={() => openScript(saved)}>Open Script</button>
      {saved.reloadError && <p role="alert">{saved.reloadError}</p>}
    </div>}
  </section>;
}
