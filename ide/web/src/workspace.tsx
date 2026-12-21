import { useEffect, useRef, useState } from "react";
import type { AssetSetupStatus, CliActionResult, InspectorStatus, PakkuSummary, PrismGroupSummary, PrismInstance, WorkspaceConfig } from "@lodestone/protocol";
import { getJson } from "./compare";
import { postJson } from "./api";
import { BrowseButton } from "./browse-button";

type PrismList = { root: string | null; groups: PrismGroupSummary[] };

export function WorkspaceDialog({ close, onConnect, onSave, onCommand }: {
  close: () => void;
  onConnect: (status: InspectorStatus) => void;
  onSave: (status: InspectorStatus) => void;
  onCommand: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [config, setConfig] = useState<WorkspaceConfig>();
  const [hasSavedRoot, setHasSavedRoot] = useState(false);
  const [jarPath, setJarPath] = useState("");
  const [prism, setPrism] = useState<PrismList>();
  const [pakku, setPakku] = useState<PakkuSummary>();
  const [group, setGroup] = useState("");
  const [create, setCreate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    dialog.current?.showModal();
    const controller = new AbortController();
    const report = (error: Error) => { if (!controller.signal.aborted) setError(error.message); };
    void getJson<WorkspaceConfig>("/api/workspace", controller.signal).then((next) => {
      setConfig(next);
      setHasSavedRoot(!!(next.packPath || next.instancePath));
      setJarPath(next.minecraftJarPath ?? "");
    }).catch(report);
    void getJson<PrismList>("/api/prism/instances", controller.signal).then(setPrism).catch(report);
    void getJson<PakkuSummary>("/api/pakku", controller.signal).then(setPakku).catch(report);
    return () => controller.abort();
  }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function save(next: WorkspaceConfig) {
    const saved = await postJson<WorkspaceConfig>("/api/workspace", next);
    setConfig(saved);
    setHasSavedRoot(!!(saved.packPath || saved.instancePath));
    onSave(await getJson<InspectorStatus>("/api/status"));
    return saved;
  }

  async function refresh() {
    await Promise.all([
      getJson<PrismList>("/api/prism/instances").then(setPrism),
      getJson<PakkuSummary>("/api/pakku").then(setPakku),
    ]);
  }

  async function command(path: string, body: object) {
    onCommand();
    const result = await postJson<CliActionResult | { ok: true; running: true }>(path, body);
    if (!result.ok) throw new Error(result.stderr.trim() || `Command failed with exit code ${result.exitCode}.`);
  }

  const selectedPrism = prism?.groups.flatMap(({ instances }) => instances)
    .find(({ instancePath }) => instancePath === config?.instancePath);

  return <dialog className="workspace-dialog" ref={dialog} onClose={close} aria-labelledby="workspace-title">
    <h2 id="workspace-title">Workspace</h2>
    {!config && !error && <p role="status">Loading workspace…</p>}
    {config && <fieldset disabled={busy}>
      <section className="workspace-fields">
        {([["packPath", "Pack source folder"], ["instancePath", "Minecraft instance folder"],
          ["prismRoot", "Prism Launcher folder"]] as const).map(([key, label]) => <div key={key} className="workspace-path-field">
          <label htmlFor={key}>{label}</label>
          <div className="path-input">
            <input id={key} value={config[key] ?? ""} placeholder={key === "prismRoot" ? prism?.root ?? "Auto-detect" : undefined}
              onChange={(event) => setConfig({ ...config, [key]: event.target.value })} />
            <BrowseButton kind="directory" title={label} startPath={config[key] || (key === "prismRoot" ? prism?.root ?? "" : "")}
              onSelect={(path) => setConfig((current) => current && { ...current, [key]: path })} onError={setError} />
          </div>
        </div>)}
        <div className="pack-actions">
          <button onClick={() => void run(async () => { await save(config); await refresh(); setMessage("Workspace saved."); })}>Save paths</button>
          <button disabled={!hasSavedRoot} onClick={() => void run(async () => {
            onSave(await postJson<InspectorStatus>("/api/workspace/rescan", {}));
            await refresh();
            setMessage("Pack scan complete.");
          })}>Rescan Pack</button>
          <button disabled={!config.instancePath?.trim()} onClick={() => void run(async () => {
            const saved = await save(config);
            onConnect(await postJson<InspectorStatus>("/api/bridge/connect", { instancePath: saved.instancePath }));
          })}>Connect Bridge</button>
          {config.packPath?.trim() && config.instancePath?.trim() && config.packPath.trim() !== config.instancePath.trim() &&
            <button onClick={() => void run(async () => {
              await save(config);
              const result = await postJson<{ copied: number }>("/api/workspace/sync-overrides", {});
              await refresh();
              setMessage("Copied " + result.copied + " override files.");
            })}>Sync Overrides</button>}
        </div>
      </section>
      <section className="workspace-fields">
        <h3>Minecraft client JAR</h3>
        <form className="workspace-fields" onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            const status = await postJson<AssetSetupStatus>("/api/assets/jar", { minecraftJarPath: jarPath });
            setConfig((current) => current && { ...current, minecraftJarPath: status.minecraftJarPath });
            setJarPath(status.minecraftJarPath ?? "");
            onSave(await getJson<InspectorStatus>("/api/status"));
            setMessage("Client JAR saved.");
          });
        }}>
          <div className="workspace-path-field">
            <label htmlFor="workspace-client-jar">Client JAR path</label>
            <div className="path-input">
              <input id="workspace-client-jar" value={jarPath} onChange={(event) => setJarPath(event.target.value)} required />
              <BrowseButton kind="jar" title="Minecraft client JAR" startPath={jarPath} onSelect={setJarPath} onError={setError} />
            </div>
          </div>
          <div className="pack-actions"><button disabled={!jarPath.trim()}>Use Client JAR</button></div>
        </form>
      </section>
      <section>
        <h3>Pakku</h3>
        <p>{pakku?.detected ? pakku.projectCount + " projects · " + pakku.mods.length + " mods" : "No Pakku files found in the saved pack folder."}</p>
        <div className="pack-actions">
          {(["Fetch", "Update", "Export"] as const).map((label) => <button key={label} disabled={!pakku?.packPath} title={label === "Update" ? "Update all Pakku projects" : undefined}
            onClick={() => void run(async () => {
              const action = label.toLowerCase();
              const args = action === "update" ? ["--all"] : action === "fetch" ? ["--shelve"] : [];
              await command("/api/cli/pakku", { action, args });
              await refresh();
              setMessage(`${label} complete.`);
            })}>{label}</button>)}
        </div>
      </section>
      <section>
        <h3>Prism Launcher instances</h3>
        {!prism?.groups.some(({ instances }) => instances.length) && <p>No Prism instances found.</p>}
        <div className="prism-instances">
          {prism?.groups.filter(({ instances }) => instances.length).map(({ name, instances }) => <div key={name ?? ""}>
            <h4>{name ?? "Ungrouped"}</h4>
            {instances.map((instance) => <button key={instance.id} title={instance.instancePath}
              aria-pressed={config.instancePath === instance.instancePath}
              onClick={() => void run(async () => {
                await save({ ...config, instancePath: instance.instancePath });
                await refresh();
                setMessage("Selected " + instance.name + ".");
              })}>
              <strong>{instance.name}</strong>
              <small>{[instance.minecraftVersion, instance.loader, instance.hasBridge ? "Bridge found" : null].filter(Boolean).join(" · ")}</small>
            </button>)}
          </div>)}
        </div>
        <div className="pack-actions">
          <button disabled={!selectedPrism} onClick={() => void run(async () => {
            if (!selectedPrism) return;
            await command("/api/cli/prism/launch", { instanceDir: selectedPrism.id });
            setMessage("Prism launch requested.");
          })}>Launch in Prism</button>
        </div>
        <button aria-expanded={create} onClick={() => setCreate(!create)}>Create Prism Instance</button>
        {create && <form className="prism-create" onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          void run(async () => {
            const saved = await save(config);
            const instance = await postJson<PrismInstance>("/api/prism/instances", {
              name: fields.get("name"), minecraftVersion: fields.get("minecraftVersion"),
              loader: fields.get("loader"), loaderVersion: fields.get("loaderVersion") || undefined,
              group: group === "new" ? fields.get("newGroup") : group.slice(1) || undefined,
            });
            await save({ ...saved, instancePath: instance.instancePath });
            await refresh();
            setCreate(false);
            setMessage("Created " + instance.name + ".");
          });
        }}>
          <label>Name<input name="name" required maxLength={80} /></label>
          <label>Minecraft version<input name="minecraftVersion" defaultValue="1.21.1" required /></label>
          <label>Loader<select name="loader"><option value="neoforge">NeoForge</option><option value="fabric">Fabric</option></select></label>
          <label>Loader version<input name="loaderVersion" placeholder="Recommended version" /></label>
          <label>Prism group<select value={group} onChange={(event) => setGroup(event.target.value)}>
            <option value="">Ungrouped</option>
            {prism?.groups.flatMap(({ name }) => name ? [<option key={name} value={":" + name}>{name}</option>] : [])}
            <option value="new">New group</option>
          </select></label>
          {group === "new" && <label>New group name<input name="newGroup" maxLength={80} required /></label>}
          <button className="primary-button">Create and select</button>
        </form>}
      </section>
    </fieldset>}
    {error && <p className="pack-error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <div className="dialog-actions"><button onClick={close}>Close</button></div>
  </dialog>;
}
