import { Fragment, useEffect, useState, type ReactNode } from "react";
import type { AssetSetupStatus, PrismInstance, PrismListResponse, WorkspaceConfig } from "@lodestone/protocol";
import { postJson } from "./api";
import { BrowseButton } from "./browse-button";
import { getJson } from "./compare";
import "./setup-gate.css";

const loaderNames: Record<string, string> = { fabric: "Fabric", neoforge: "NeoForge", forge: "Forge", quilt: "Quilt" };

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

  useEffect(() => {
    if (!switching || busy) return;
    function cancel(event: KeyboardEvent) {
      if (event.key === "Escape") setSwitching(false);
    }
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [switching, busy]);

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
  const instances = list?.groups.flatMap(group => group.instances.map(item => ({ item, group: group.name }))) ?? [];
  const matches = instances.filter(({ item, group }) =>
    [item.name, item.minecraftVersion, item.loader, group].some(v => v?.toLowerCase().includes(query)));
  const missing = selection?.needsClientJar;
  if (!assets) return <main className="asset-setup"><p role={error ? "alert" : "status"}>{error || "Loading…"}
    {error && <button onClick={() => window.location.reload()}>Retry</button>}</p></main>;
  return <>{open && <Fragment key={session}>{children}</Fragment>}{(!open || switching) && <main className="asset-setup">
    <fieldset disabled={busy}>
      <div className="asset-setup-panel">
        <header>
          <h1>Which pack are you working on?</h1>
          <input type="search" aria-label="Filter instances" placeholder="Filter instances" value={filter} onChange={e => setFilter(e.target.value)} />
        </header>
        <section className="asset-instances" aria-label="Prism instances">
          {!list ? <p role="status">Looking for Prism instances…</p>
            : !instances.length ? <p>No Prism instances found. Open a pack folder below, or set the Prism data folder under Advanced.</p>
            : !matches.length ? <p>No instance matches the filter.</p>
            : matches.map(({ item, group }) => <button key={item.id} aria-pressed={instance?.id === item.id} onClick={() => choose(pack, item)}>
              <strong>{item.name}</strong>
              <small>{[item.minecraftVersion && "Minecraft " + item.minecraftVersion,
                item.loader && (loaderNames[item.loader.toLowerCase()] ?? item.loader), group,
                !item.bridgeAvailable && "Offline only, no live bridge"].filter(Boolean).join(", ")}</small>
            </button>)}
        </section>
        <footer>
          <label htmlFor="setup-pack">{instance ? "Pack source folder (optional)" : "Pack folder"}</label>
          <form className="asset-setup-input" onSubmit={event => {
            event.preventDefault();
            if (!busy && (pack || instance)) void choose(pack, instance, !!instance || !!selection && !selection.pakku);
          }}>
            <input id="setup-pack" placeholder="Path to your pack folder" value={pack} onChange={e => { setPack(e.target.value); setSelection(undefined); setName(e.target.value.split(/[\\/]/).pop() ?? ""); }} />
            <BrowseButton kind="directory" title="Open a pack folder" startPath={pack} onSelect={path => choose(path, instance)} onError={setError} />
            <button className="primary-button" disabled={!pack && !instance}>
              {instance ? "Open " + instance.name : "Open pack"}
            </button>
          </form>
          {selection?.pakku && !instance && <>
            <label htmlFor="setup-name">Step 2 (optional). Select an instance above or name a new test instance.</label>
            <div className="asset-setup-input">
              <input id="setup-name" aria-label="Test instance name" value={name} onChange={e => setName(e.target.value)} />
              <button disabled={!["fabric", "neoforge"].includes(selection.loader ?? "") || !name} onClick={() => choose(pack, undefined, true, jar, true)}>Create a test instance</button>
              <button onClick={() => choose(pack, undefined, true)}>Later</button>
            </div>
          </>}
          {missing && <p>Select a client JAR for {missing === "unknown" ? "Minecraft" : missing}.{" "}
            {missing !== "unknown" && <button onClick={() => run(async () => {
              const result = await postJson<{ minecraftJarPath: string }>("/api/setup/client-jar", { version: missing });
              setJar(result.minecraftJarPath);
              await choose(pack, instance, !!instance || !selection?.pakku, result.minecraftJarPath);
            })}>Download from Mojang</button>}
          </p>}
          <details>
            <summary>Advanced</summary>
            <label htmlFor="setup-root">Prism data folder</label>
            <div className="asset-setup-input">
              <input id="setup-root" value={root} placeholder={list?.detectedRoot ?? ""} onChange={e => changeRoot(e.target.value)} />
              <BrowseButton kind="directory" title="Prism data folder" startPath={root} onSelect={changeRoot} onError={setError} />
            </div>
            <label htmlFor="setup-jar">Client JAR</label>
            <div className="asset-setup-input">
              <input id="setup-jar" value={jar} onChange={e => setJar(e.target.value)} />
              <BrowseButton kind="jar" title="Minecraft client JAR" startPath={jar} onSelect={setJar} onError={setError} />
            </div>
            <div className="asset-setup-jars">{assets?.detectedJars.map(j =>
              <button key={j.path} disabled={!j.valid} onClick={() => setJar(j.path)}>{j.version} · {j.path}</button>)}</div>
          </details>
          {error && <p role="alert">{error}</p>}
          {busy && <p role="status">Opening pack…</p>}
          <div className="asset-setup-actions">
            <button onClick={() => run(async () => {
              await postJson("/api/workspace", { packPath: null, instancePath: null });
              if (switching) setSession(v => v + 1);
              setOpen(true);
              setSwitching(false);
            })}>Look around with sample data</button>
            {switching && <button onClick={() => setSwitching(false)}>Cancel</button>}
          </div>
        </footer>
      </div>
    </fieldset>
  </main>}</>;
}
