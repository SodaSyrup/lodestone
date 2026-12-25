import { useEffect, useState } from "react";
import type { VirtualOverlaySummary } from "@lodestone/protocol";
import { postJson } from "./api";
import { getJson } from "./compare";
import { Scope } from "./editor";

export function Overlay({ revision, live }: {
  revision: number; live: boolean;
}) {
  const [data, setData] = useState<VirtualOverlaySummary>();
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void getJson<VirtualOverlaySummary>("/api/overlay", controller.signal).then((next) => {
      if (!controller.signal.aborted) { setData(next); setError(""); }
    }).catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [revision]);

  async function reconcile() {
    setChecking(true);
    setError("");
    try {
      const { reconciliationIssues } = await postJson<Pick<VirtualOverlaySummary, "reconciliationIssues">>("/api/overlay/reconcile", {});
      setData((current) => current && { ...current, reconciliationIssues });
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setChecking(false);
    }
  }

  return <section className="change-group overlay">
    <div className="change-heading"><strong>Changes that need a restart</strong>
      <button disabled={!live || checking} onClick={() => void reconcile()}>Check against live snapshot</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p role="status">Loading overlay…</p>}
    {data && <>
      {!data.virtualItems.length && !data.configDiffs.length && !data.modJarChanges.length && <p role="status">No overlay changes on disk.</p>}
      <ul className="version-changes">
        {data.virtualItems.map(({ kind, id, name, sourcePath }) => <li key={`${kind}:${id}`}>
          <Scope scope="GAME_RESTART" /> <strong>{name}</strong> <code>{id}</code> <span>{kind}</span>
          <code>{sourcePath}</code>
        </li>)}
        {data.configDiffs.map(({ file, key, modId, reloadScope, liveValue, diskValue }) => <li key={JSON.stringify([file, key, modId])}>
          <Scope scope={reloadScope} /> <code>{file}</code>
          <code>{key}</code> <code>{liveValue} → {diskValue}</code>
        </li>)}
        {data.modJarChanges.map(({ file, modId, name, version, status }) => <li key={JSON.stringify([file, modId, version, status])}>
          <Scope scope="GAME_RESTART" /> <span className={`change-badge ${status}`}>{status === "added" ? "Added" : "Removed"}</span>
          <strong>{name ?? modId ?? file}</strong> <code>{version}</code> <code>{file}</code>
        </li>)}
      </ul>
      {data.reconciliationIssues.length > 0 && <ul>{data.reconciliationIssues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
    </>}
  </section>;
}
