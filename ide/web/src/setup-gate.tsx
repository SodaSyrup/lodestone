import { Fragment, useEffect, useState, type ReactNode } from "react";
import type { AssetSetupStatus, PrismInstance, PrismListResponse, WorkspaceConfig } from "@lodestone/protocol";
import { postJson } from "./api";
import { BrowseButton } from "./browse-button";
import { getJson } from "./compare";
import "./setup-gate.css";

type Selection = {
  version: string | null;
  loader: string | null;
  pakku: boolean;
  packName?: string;
  bridgeAvailable: boolean;
  needsClientJar?: string;
};

export function SetupGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState(0);
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [assets, setAssets] = useState<AssetSetupStatus>();
  const [list, setList] = useState<PrismListResponse>();
  const [filter, setFilter] = useState("");
  const [root, setRoot] = useState("");
  const [jar, setJar] = useState("");
  const [pack, setPack] = useState("");
  const [name, setName] = useState("");
  const [instance, setInstance] = useState<PrismInstance>();
  const [selection, setSelection] = useState<Selection>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([getJson<AssetSetupStatus>("/api/assets/status", signal), getJson<WorkspaceConfig>("/api/workspace", signal)])
      .then(([status, workspace]) => {
        setAssets(status);
        setRoot(workspace.prismRoot ?? "");
        setJar(status.minecraftJarPath ?? "");
        setOpen(status.valid && !!(workspace.packPath || workspace.instancePath));
      }).catch(e => { if (!signal.aborted) setError(e.message); });
    function change() {
      setSelection(undefined);
      setInstance(undefined);
      setPack("");
      setError("");
      setSwitching(true);
    }
    window.addEventListener("switch-pack", change);
    return () => { controller.abort(); window.removeEventListener("switch-pack", change); };
  }, []);

  useEffect(() => {
    if (!assets || (open && !switching)) return;
    const controller = new AbortController();
    setList(undefined);
    getJson<PrismListResponse>("/api/prism/instances?root=" + encodeURIComponent(root), controller.signal)
      .then(setList).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [root, assets, open, switching]);

  function changeRoot(path: string) {
    setRoot(path);
    setInstance(undefined);
    setSelection(undefined);
  }

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await task(); } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  function choose(folder: string, item?: PrismInstance, finish = false, client = jar, create = false) {
    return run(async () => {
      const body = { packPath: folder, instanceDir: item?.id, prismRoot: root, minecraftJarPath: client };
      const next = await postJson<Selection>("/api/setup", { ...body, preview: true });
      setSelection(next);
      setInstance(item);
      setPack(folder);
      if (folder !== pack || !selection) setName(next.packName ?? folder.split(/[\\/]/).filter(Boolean).pop() ?? "");
      if (!finish && (item || next.pakku)) return;
      if (next.needsClientJar) return;
      await postJson("/api/setup", body);
      if (create) {
        const result = await postJson<{ id: string; sync?: { failed: unknown[] } }>("/api/prism/instances", {
          name, loader: next.loader, minecraftVersion: next.version,
          installBridge: next.bridgeAvailable, installPakkuMods: true, linkAsActive: true,
        });
        if (result.sync?.failed.length) {
          setList(await getJson<PrismListResponse>("/api/prism/instances"));
          throw new Error("The instance was created. Select it and use Play to retry the sync.");
        }
      }
      window.location.reload();
    });
  }


  const query = filter.toLowerCase();
  const missing = selection?.needsClientJar;
  if (!assets) return <main className="asset-setup"><p role={error ? "alert" : "status"}>{error || "Loading…"}
    {error && <button onClick={() => window.location.reload()}>Retry</button>}</p></main>;
  return <>{open && <Fragment key={session}>{children}</Fragment>}{(!open || switching) && <main className="asset-setup">
    <section className="asset-setup-panel">
      <h1>Which pack are you working on?</h1>
      <fieldset disabled={busy}>
        <h2>{pack && selection?.pakku ? "Which instance will you use for testing?" : "Prism instances"}</h2>
        <div className="asset-setup-input">
          <input type="search" placeholder="Filter instances" value={filter} onChange={e => setFilter(e.target.value)} />
        </div>
        <div className="asset-setup-jars">
          {list?.groups.map(group => group.instances.filter(item =>
            [item.name, item.minecraftVersion, item.loader, group.name].some(v => v?.toLowerCase().includes(query)))
            .map(item => <button key={item.id} aria-pressed={instance?.id === item.id} onClick={() => choose(pack, item)}>
              <strong>{item.name}</strong> {item.minecraftVersion} {item.loader}{group.name && ` · ${group.name}`}
              {!item.bridgeAvailable && <small>Offline only, no live bridge</small>}
            </button>))}
        </div>
        <h2>{instance ? "My pack source is in another folder" : "Open a pack folder"}</h2>
        <div className="asset-setup-input">
          <input aria-label="Pack folder" value={pack} onChange={e => { setPack(e.target.value); setSelection(undefined); setName(e.target.value.split(/[\\/]/).pop() ?? ""); }} />
          <BrowseButton kind="directory" title="Open a pack folder" startPath={pack} onSelect={path => choose(path, instance)} onError={setError} />
          <button disabled={!pack && !instance} onClick={() => choose(pack, instance, !!instance || !!selection && !selection.pakku)}>
            {instance ? "Open " + instance.name : "Open a pack folder"}
          </button>
        </div>
        {selection?.pakku && !instance && <div className="asset-setup-input">
          <input aria-label="Test instance name" value={name} onChange={e => setName(e.target.value)} />
          <button disabled={!["fabric", "neoforge"].includes(selection.loader ?? "") || !name} onClick={() => choose(pack, undefined, true, jar, true)}>Create a test instance</button>
          <button onClick={() => choose(pack, undefined, true)}>Later</button>
        </div>}
        {missing && <p>Select a client JAR for {missing === "unknown" ? "Minecraft" : missing}.{" "}
          {missing !== "unknown" && <button onClick={() => run(async () => {
            const result = await postJson<{ minecraftJarPath: string }>("/api/setup/client-jar", { version: missing });
            setJar(result.minecraftJarPath);
            await choose(pack, instance, !!instance || !selection?.pakku, result.minecraftJarPath);
          })}>Download from Mojang</button>}
        </p>}
        <details>
          <summary>Advanced</summary>
          <label>Prism data folder</label>
          <div className="asset-setup-input">
            <input value={root} placeholder={list?.detectedRoot ?? ""} onChange={e => changeRoot(e.target.value)} />
            <BrowseButton kind="directory" title="Prism data folder" startPath={root} onSelect={changeRoot} onError={setError} />
          </div>
          <label>Client JAR</label>
          <div className="asset-setup-input">
            <input value={jar} onChange={e => setJar(e.target.value)} />
            <BrowseButton kind="jar" title="Minecraft client JAR" startPath={jar} onSelect={setJar} onError={setError} />
          </div>
          <div className="asset-setup-jars">{assets?.detectedJars.map(j =>
            <button key={j.path} disabled={!j.valid} onClick={() => setJar(j.path)}>{j.version} · {j.path}</button>)}</div>
        </details>
        <button onClick={() => run(async () => {
          await postJson("/api/workspace", { packPath: null, instancePath: null });
          if (switching) setSession(v => v + 1);
          setOpen(true);
          setSwitching(false);
        })}>Look around with sample data</button>
        {switching && <button onClick={() => setSwitching(false)}>Cancel</button>}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Opening pack…</p>}
    </section>
  </main>}</>;
}
