import { useEffect, useState } from "react";
import type { SyncConflict } from "@lodestone/protocol";
import { postJson } from "./api";

const reasons = {
  "instance-changed": "The instance file changed.",
  "both-changed": "Both files changed.",
  untracked: "The instance has a different file.",
  "removed-from-pack": "The file belongs to an earlier pack or version.",
  "duplicate-mod": "Another file has the same mod ID.",
};

export function useSyncChanges(workspace: number, revision: number) {
  const [rows, setRows] = useState<SyncConflict[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/workspace/sync-status", { signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setRows(data);
      setError("");
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [workspace, revision]);
  return { rows, error };
}

export function SyncPanel({ rows, error, refresh }: ReturnType<typeof useSyncChanges> & { refresh(): void }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const removes = (row: SyncConflict) => row.reason === "removed-from-pack" || row.reason === "duplicate-mod";
  async function resolve(items: SyncConflict[], action: string) {
    setBusy(true);
    try {
      await postJson("/api/workspace/sync-resolve", { paths: items.map(r => r.path), action });
      setMessage("");
      refresh();
    } catch (e) { setMessage((e as Error).message); }
    finally { setBusy(false); }
  }
  async function compare(path: string) {
    try {
      const response = await fetch("/api/workspace/sync-diff?path=" + encodeURIComponent(path));
      const data = await response.json();
      setMessage(response.ok ? data || "No differences." : data.error);
    } catch (e) { setMessage((e as Error).message); }
  }
  if (error) return <p role="alert">{error}</p>;
  if (!rows.length) return <p role="status">No instance changes.</p>;
  return <fieldset className="sync-panel" disabled={busy}>
    <p>Sync kept these instance files. Replaced and removed files go to <code>.lodestone/backups</code> in the instance.</p>
    <button disabled={!rows.some(r => r.canCopy)} onClick={() => resolve(rows.filter(r => r.canCopy), "copy-to-pack")}>Copy all overrides to pack</button>
    <button onClick={() => resolve(rows, "use-pack")}>Use all pack versions</button>
    {message && <pre>{message}</pre>}
    {rows.map(row => <p key={row.path}>
      <code>{row.path}</code> {reasons[row.reason]}{" "}
      <button onClick={() => compare(row.path)}>Compare</button>
      <button disabled={!row.canCopy} onClick={() => resolve([row], "copy-to-pack")}>Copy to pack</button>
      <button onClick={() => resolve([row], "use-pack")}>{removes(row) ? "Remove from instance" : "Use pack version"}</button>
    </p>)}
  </fieldset>;
}
