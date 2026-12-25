import { fileSource, TargetPathBadge } from "./target-badge";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ItemEntry, ObliteratorConfig, ObliteratorListKey, ObliteratorSummary, ObliteratorToggleRequest } from "@lodestone/protocol";
import { postJson } from "./api";
import { getJson } from "./compare";
import { Slot, type SelectEntry, type VisualCatalog } from "./visuals";

const endpoint = "/api/obliterator";

export const itemRuleLists = [
  ["blacklisted_items", "Blacklisted Items", "Obliterated"],
  ["only_disable_interactions", "Disable Interactions", "No Interact"],
  ["only_disable_attacks", "Disable Attacks", "No Attack"],
  ["only_disable_recipes", "Disable Recipes", "No Recipes"],
] as const;
const ruleLists = [...itemRuleLists, ["blacklisted_nbt", "Blacklisted NBT"]] as const;
export type OpenObliterator = (path: string, root: ObliteratorSummary["rootKind"]) => void;

export function useObliterator(workspaceRevision: number, revision: number) {
  const [data, setData] = useState<{ workspaceRevision: number; summary?: ObliteratorSummary; error?: string }>();
  const [busy, setBusy] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const request = useRef(0);
  const writing = useRef(false);
  const activeWorkspace = useRef(workspaceRevision);
  activeWorkspace.current = workspaceRevision;

  useEffect(() => {
    const controller = new AbortController();
    const id = ++request.current;
    void getJson<ObliteratorSummary>(endpoint, controller.signal).then((summary) => {
      if (!controller.signal.aborted && id === request.current) setData({ workspaceRevision, summary });
    }).catch((error: Error) => {
      if (!controller.signal.aborted && id === request.current) {
        setData((current) => ({ workspaceRevision, summary: current?.workspaceRevision === workspaceRevision
          ? current.summary : undefined, error: error.message }));
      }
    });
    return () => controller.abort();
  }, [workspaceRevision, revision, refreshVersion]);

  async function mutate<T>(path: string, body: object, update?: (result: T) => ObliteratorSummary) {
    if (writing.current) return undefined;
    writing.current = true;
    ++request.current;
    setBusy(true);
    setData((current) => current && { ...current, error: undefined });
    try {
      const result = await postJson<T>(path, body);
      if (activeWorkspace.current !== workspaceRevision) return undefined;
      if (update) {
        ++request.current;
        setData({ workspaceRevision, summary: update(result) });
      }
      return result;
    } catch (error) {
      if (activeWorkspace.current !== workspaceRevision) return undefined;
      setData((current) => ({ workspaceRevision, summary: current?.workspaceRevision === workspaceRevision
        ? current.summary : undefined, error: (error as Error).message }));
      return undefined;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  return {
    summary: data?.workspaceRevision === workspaceRevision ? data.summary : undefined,
    error: data?.workspaceRevision === workspaceRevision ? data.error : undefined,
    busy,
    toggle: (body: ObliteratorToggleRequest) => mutate<ObliteratorSummary>(`${endpoint}/toggle`, body, (result) => result),
    save: (body: Partial<ObliteratorConfig>) => mutate<ObliteratorSummary>(endpoint, body, (result) => result),
    sync: () => mutate<{ ok: true; targetPath: string }>(`${endpoint}/sync`, {}),
    refresh: () => setRefreshVersion((value) => value + 1),
  };
}

export type ObliteratorState = ReturnType<typeof useObliterator>;

function compileRule(rule: string) {
  return new RegExp(`^(?:${rule.slice(1)})(?![\\s\\S])`);
}

const compiledLists = new WeakMap<string[], { exact: Set<string>; patterns: [string, RegExp][] }>();

function matchRules(id: string, rules: string[] | undefined, exactOnly: boolean) {
  if (!rules?.length) return [];
  let compiled = compiledLists.get(rules);
  if (!compiled) {
    const exact = new Set<string>();
    const patterns: [string, RegExp][] = [];
    for (const rule of rules) {
      if (!rule.startsWith("!")) exact.add(rule);
      else {
        try {
          patterns.push([rule, compileRule(rule)]);
        } catch {
          // A pattern can use Java syntax that the browser does not support.
        }
      }
    }
    compiled = { exact, patterns };
    compiledLists.set(rules, compiled);
  }
  const exact = compiled.exact.has(id) ? [id] : [];
  return exactOnly ? exact : [...exact, ...compiled.patterns.filter(([, pattern]) => pattern.test(id)).map(([rule]) => rule)];
}

export function matchObliteratorItem(itemId: string, config?: ObliteratorConfig) {
  const exact = config?.use_hashmap_optimizations ?? false;
  const blacklisted = matchRules(itemId, config?.blacklisted_items, exact);
  const interactions = matchRules(itemId, config?.only_disable_interactions, exact);
  const attacks = matchRules(itemId, config?.only_disable_attacks, exact);
  const recipes = matchRules(itemId, config?.only_disable_recipes, exact);
  return { blacklisted, interactions, attacks, recipes, any: !!(blacklisted.length || interactions.length || attacks.length || recipes.length) };
}

function previewRule(rule: string, items: Iterable<ItemEntry>) {
  try {
    if (rule === "!") throw new Error("Enter a regular expression after !.");
    const pattern = compileRule(rule);
    const names: string[] = [];
    let count = 0;
    for (const item of items) {
      if (!pattern.test(item.id)) continue;
      count++;
      if (names.length < 5) names.push(item.name);
    }
    return { count, names };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

export function ObliteratorSidebar({ state, catalog, select, open, canCreate, canSync }: {
  state: ObliteratorState;
  catalog: VisualCatalog;
  select: SelectEntry;
  open: OpenObliterator;
  canCreate: boolean;
  canSync: boolean;
}) {
  const { summary, error, busy, save, toggle, sync } = state;
  const [list, setList] = useState<ObliteratorListKey>("blacklisted_items");
  const [input, setInput] = useState("");
  const [syncedPath, setSyncedPath] = useState("");
  const entry = list === "blacklisted_nbt" || input.startsWith("!") ? input : input.trim();
  const config = summary?.config;
  const isRegex = entry.startsWith("!");
  const preview = useMemo(() => isRegex ? previewRule(entry, catalog.items.values()) : undefined, [entry, isRegex, catalog]);
  const previews = useMemo(() => {
    const result = new Map<string, ReturnType<typeof previewRule>>();
    if (config) for (const [key] of ruleLists) for (const rule of config[key]) {
      if (rule.startsWith("!") && !result.has(rule)) result.set(rule, previewRule(rule, catalog.items.values()));
    }
    return result;
  }, [config, catalog]);
  const suggestions = useMemo(() => {
    if (!entry || isRegex || list === "blacklisted_nbt") return [];
    const query = entry.toLowerCase();
    const matches: ItemEntry[] = [];
    for (const item of catalog.items.values()) {
      if (item.id.includes(query) || item.name.toLowerCase().includes(query)) matches.push(item);
      if (matches.length === 30) break;
    }
    return matches;
  }, [catalog, entry, isRegex, list]);
  const disabled = busy || !canCreate || !summary || !!summary.parseError;
  const hasDisabledPatterns = config?.use_hashmap_optimizations &&
    itemRuleLists.some(([key]) => config[key].some((rule) => rule.startsWith("!")));

  return <div className="sidebar-scroll obliterator-sidebar">
    {error && <p className="obliterator-warning" role="alert">{error}</p>}
    {!summary && !error && <p role="status">Loading Item Obliterator…</p>}
    {summary && <section>
      <strong>Configuration</strong>
      {summary.relativePath ? <>
        <TargetPathBadge source={fileSource(summary.relativePath, summary.rootKind === "instance")}
          path={summary.relativePath} mirrored={canSync && summary.rootKind === "pack"} />
        <div className="obliterator-buttons">
          <button onClick={() => open(summary.relativePath!, summary.rootKind)}>Open JSON5</button>
          {canSync && summary.rootKind === "pack" && <button disabled={disabled} onClick={async () => {
            setSyncedPath("");
            const result = await sync();
            if (result) setSyncedPath(result.targetPath);
          }}>Sync to Instance</button>}
        </div>
        {syncedPath && <p role="status">Copied to <code>{syncedPath}</code></p>}
      </> : <button disabled={disabled} onClick={() => void save({})}>Create item_obliterator.json5</button>}
      {summary.parseError && <p className="obliterator-warning" role="alert">{summary.parseError}</p>}
    </section>}
    {config && !summary?.parseError && <>
      <form className="obliterator-add" onSubmit={async (event) => {
        event.preventDefault();
        if (disabled || !entry.trim() || preview?.error) return;
        if (await toggle({ list, entry, enabled: true })) setInput((value) => value === input ? "" : value);
      }}>
        <strong>Add Rule</strong>
        <label>Category<select value={list} onChange={(event) => setList(event.target.value as ObliteratorListKey)}>
          {ruleLists.map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select></label>
        <label>Rule<input value={input} onChange={(event) => setInput(event.target.value)}
          list="obliterator-items" placeholder={list === "blacklisted_nbt" ? "NBT text or !regex" : "Item ID or !regex"} /></label>
        <datalist id="obliterator-items">
          {suggestions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </datalist>
        {preview && <p role="status">{preview.error ?? `Matches ${preview.count} ${list === "blacklisted_nbt" ? "item IDs" : "items"} in snapshot`}
          {!!preview.names?.length && <small>{preview.names.join(", ")}</small>}</p>}
        <button className="primary-button" disabled={disabled || !entry.trim() || !!preview?.error}>Add</button>
      </form>
      {ruleLists.map(([key, label]) => <details key={key} open={config[key].length > 0}>
        <summary>{label} <span>({config[key].length})</span></summary>
        <ul>{config[key].map((rule) => {
          const pattern = previews.get(rule);
          const item = key === "blacklisted_nbt" ? undefined : catalog.items.get(rule);
          return <li key={rule}>
            {pattern ? <div className="obliterator-rule">
              <span className="obliterator-chip">REGEX</span> <code>{rule}</code>
              <small title={pattern.error}>{pattern.error ? "Preview unavailable" :
                `${pattern.count} ${key === "blacklisted_nbt" ? "item ID matches" : "matches"}`}</small>
            </div> : key !== "blacklisted_nbt" ? <button className="obliterator-item" title={rule}
              onClick={() => select("items", rule)}>
              <span className="mini-slot"><Slot catalog={catalog} ingredient={{ item: rule }} decorative /></span>
              <span>{item?.name ?? rule}</span>
            </button> : <code className="obliterator-rule">{rule}</code>}
            <button type="button" className="obliterator-remove" aria-label={`Remove ${rule} from ${label}`}
              disabled={disabled} onClick={() => void toggle({ list: key, entry: rule, enabled: false })}>×</button>
          </li>;
        })}</ul>
      </details>)}
      <section>
        <label className="obliterator-optimize"><input type="checkbox" checked={config.use_hashmap_optimizations}
          disabled={disabled} onChange={(event) => void save({ ...config, use_hashmap_optimizations: event.target.checked })} />
          Hashmap Optimization</label>
        <small>Recommended for 20+ blacklisted items</small>
        {hasDisabledPatterns && <p className="obliterator-warning" role="alert">
          Hashmap Optimization disables regex rules in the item lists.
        </p>}
      </section>
    </>}
  </div>;
}
