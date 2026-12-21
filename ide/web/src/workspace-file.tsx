import { lazy, Suspense, useRef, useState } from "react";

import type { KubeJsScriptEntry, ReloadScope } from "@lodestone/protocol";
import { postJson } from "./api";
import { Scope } from "./editor";

const CodeEditor = lazy(() => import("./code-editor"));

export function WorkspaceFile({ path, content, root, rootKind, reloadScope, canReload, onDirty, onReload }: {
  path: string; content: string; root: string; rootKind?: KubeJsScriptEntry["root"]; reloadScope?: ReloadScope;
  canReload: boolean; onDirty: (dirty: boolean) => void; onReload: () => void;
}) {
  const [original, setOriginal] = useState(content);
  const [draft, setDraft] = useState(content);
  const draftRef = useRef(content);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function save(next: string, syncAndReload: boolean) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setMessage("");
    try {
      const result = await postJson<{ reloadError?: string; reloaded?: boolean }>("/api/file", {
        path, root, rootKind, content: next, original, syncAndReload,
      });
      setOriginal(next);
      if (syncAndReload) onReload();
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
      <code className="crumbs" title={path}>{path}</code>
      {rootKind && reloadScope && <Scope scope={reloadScope} />}
      <span role="status">{message}</span>
      <button className="primary-button" disabled={busy || draft === original} onClick={() => void save(draft, false)}>Save</button>
      {canReload && <button disabled={busy} onClick={() => void save(draft, true)}>Save and Reload</button>}
    </div>
    <Suspense fallback={<p role="status">Loading editor…</p>}>
      <CodeEditor name={path} content={content} onChange={(next) => {
        draftRef.current = next;
        setDraft(next);
        onDirty(next !== original);
      }} onSave={(next) => void save(next, false)} />
    </Suspense>
  </section>;
}
