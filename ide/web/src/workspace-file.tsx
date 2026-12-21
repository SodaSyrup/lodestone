import { fileSource, instancePathFor, serverOnly, TargetPathBadge } from "./target-badge";
import { lazy, Suspense, useRef, useState } from "react";

import { parseConfigDocument } from "./config-parser";
import { VisualConfigEditor } from "./visual-config-editor";
import type { ConfigSpecEntry, KubeJsLogError, KubeJsScriptBucket, KubeJsScriptEntry, ReloadScope } from "@lodestone/protocol";
import { postJson } from "./api";
import { Scope } from "./editor";

const CodeEditor = lazy(() => import("./code-editor"));

const recipes = (statement: string) => `ServerEvents.recipes(event => {\n  ${statement}\n})`;
const snippets: Record<KubeJsScriptBucket, Record<string, string>> = {
  server_scripts: {
    "Remove Recipe": recipes("event.remove({ id: 'minecraft:stick' })"),
    Shaped: recipes("event.shaped('minecraft:stick', ['P', 'P'], { P: 'minecraft:oak_planks' })"),
    Shapeless: recipes("event.shapeless('minecraft:stick', ['minecraft:oak_planks'])"),
    Smelting: recipes("event.smelting('minecraft:glass', 'minecraft:sand')"),
    "Add Tag": "ServerEvents.tags('item', event => {\n  event.add('c:custom', 'minecraft:stone')\n})",
  },
  client_scripts: {
    Tooltip: "ItemEvents.modifyTooltips(event => {\n  event.add('minecraft:stone', Text.gray('Custom tooltip'))\n})",
  },
  startup_scripts: {
    "Custom Item": "StartupEvents.registry('item', event => {\n  event.create('custom_item')\n})",
    "Custom Block": "StartupEvents.registry('block', event => {\n  event.create('custom_block')\n})",
  },
};

export function WorkspaceFile({ separateInstance, instanceOnly, specs, path, content, root, rootKind, reloadScope, canReload, onDirty, onSaved, jumpLine, jumpSeq, scriptErrors }: {
  separateInstance: boolean; instanceOnly: boolean;
  specs?: ConfigSpecEntry[];
  path: string; content: string; root: string; rootKind?: KubeJsScriptEntry["root"]; reloadScope?: ReloadScope;
  jumpLine?: number; jumpSeq?: number; scriptErrors?: KubeJsLogError[];
  canReload: boolean; onDirty: (dirty: boolean) => void; onSaved: (content: string) => void;
}) {
  const instance = rootKind === "instance" || (!rootKind && instanceOnly);
  const destination = instancePathFor(path);
  const config = /\.(toml|json5?|ya?ml|properties|cfg)$/i.test(path) && !/(^|\/)kubejs\//i.test(path);
  const [mode, setMode] = useState(() => config && parseConfigDocument(path, content).ok ? "Visual" : "Raw");
  const [original, setOriginal] = useState(content);
  const [draft, setDraft] = useState(content);
  const draftRef = useRef(content);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const [appendSnippet, setAppendSnippet] = useState<{ text: string; seq: number }>();
  const [errorJump, setErrorJump] = useState<{ line: number; sourceSeq?: number; seq: number }>();
  const bucket = rootKind && (Object.keys(snippets) as KubeJsScriptBucket[]).find((key) => path.includes(`/${key}/`));
  const targetLine = errorJump && errorJump.sourceSeq === jumpSeq ? errorJump.line : jumpLine;

  const autoApply = /(?:^|\/)kubejs\/(server_scripts|client_scripts)\/.+\.[jt]s$/i.test(path);

  function change(next: string) {
    draftRef.current = next;
    setDraft(next);
    onDirty(next !== original);
  }

  async function save(next: string, syncAndReload?: boolean) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setMessage("");
    try {
      const result = await postJson<{ reloadError?: string; reloaded?: boolean }>("/api/file", {
        path, root, rootKind, content: next, original, syncAndReload,
      });
      setOriginal(next);
      onSaved(next);
      onDirty(draftRef.current !== next);
      setMessage(result.reloadError ? `Saved. ${result.reloadError}` : result.reloaded ? "Saved and reloaded." : "Saved.");
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return <section className="editor-document workspace-file" aria-label="Workspace file editor">
    <div className="breadcrumb-bar">
      <TargetPathBadge source={fileSource(path, instance)} path={path}
        mirrored={!serverOnly(path) && separateInstance && !instance && (destination !== path || path.startsWith("kubejs/") || path === "config/item_obliterator.json5")} />
      {rootKind && reloadScope && <Scope scope={reloadScope} />}
      {config && <div className="pills" role="group" aria-label="Config editor mode">
        {["Visual", "Split", "Raw"].map(option => <button key={option} aria-pressed={mode === option}
          onClick={() => setMode(option)}>{option}</button>)}
      </div>}
      <span role="status">{message}</span>
      <button className="primary-button" disabled={busy || draft === original} onClick={() => void save(draft)}>Save</button>
      {canReload && !serverOnly(path) && !autoApply && <button disabled={busy} onClick={() => void save(draft, true)}>Save and Reload</button>}
    </div>
    {bucket && <div className="kubejs-snippets" role="group" aria-label="KubeJS Snippets">
      <strong>KubeJS Snippets</strong>
      {Object.entries(snippets[bucket]).map(([label, text]) => <button key={label}
        onClick={() => setAppendSnippet((previous) => ({ text, seq: (previous?.seq ?? 0) + 1 }))}>+ {label}</button>)}
    </div>}
    {!!scriptErrors?.length && <details className="kubejs-file-errors">
      <summary>{scriptErrors.length} script {scriptErrors.length === 1 ? "error" : "errors"}</summary>
      <ul className="kubejs-errors">{scriptErrors.map(({ line, message }, index) => <li key={index}>
        {line && <button className="reference-link" onClick={() =>
          setErrorJump((previous) => ({ line, sourceSeq: jumpSeq, seq: (previous?.seq ?? 0) + 1 }))}>Line {line}</button>}
        <span>{message}</span>
      </li>)}</ul>
    </details>}
    <div className="workspace-panes">
      {mode !== "Raw" && <VisualConfigEditor filename={path} content={draft} specs={specs} onChange={change} />}
      {mode !== "Visual" && <Suspense fallback={<p role="status">Loading editor…</p>}>
        <CodeEditor name={path} content={draft} jumpLine={targetLine}
          jumpSeq={(jumpSeq ?? 0) + (errorJump?.seq ?? 0)} appendSnippet={appendSnippet} onChange={change} onSave={(next) => void save(next)} />
      </Suspense>}
    </div>
  </section>;
}
