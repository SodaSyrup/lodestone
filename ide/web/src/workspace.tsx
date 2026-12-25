import { Icon } from "./workbench";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AssetSetupStatus, InspectorStatus, WorkspaceConfig } from "@lodestone/protocol";
import { getJson } from "./compare";
import { postJson } from "./api";
import { BrowseButton } from "./browse-button";

export function WorkspaceModal({ title, titleId, className = "", close, children }: {
  title: string;
  titleId: string;
  className?: string;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);

  useEffect(() => { dialog.current?.showModal(); }, []);

  return <dialog className={className} ref={dialog} onClose={close} aria-labelledby={titleId}
    onPointerDown={(event) => {
      const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
      backdropPress.current = event.target === event.currentTarget &&
        (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom);
    }}
    onClick={(event) => {
      if (backdropPress.current && event.target === event.currentTarget) close();
    }}>
    <header className="workspace-modal-header">
      <h2 id={titleId}>{title}</h2>
      <button type="button" className="icon-button" aria-label="Close dialog" onClick={close}><Icon name="close" /></button>
    </header>
    {children}
  </dialog>;
}

export function WorkspaceDialog({ close, onConnect, onSave, openPrism, openPakku }: {
  close: () => void;
  onConnect: (status: InspectorStatus) => void;
  onSave: (status: InspectorStatus) => void;
  openPrism: () => void;
  openPakku: () => void;
}) {
  const [config, setConfig] = useState<WorkspaceConfig>();
  const [jarPath, setJarPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const report = (error: Error) => { if (!controller.signal.aborted) setError(error.message); };
    void getJson<WorkspaceConfig>("/api/workspace", controller.signal).then((next) => {
      setConfig(next);
      setJarPath(next.minecraftJarPath ?? "");
    }).catch(report);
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
    const saved = await postJson<WorkspaceConfig>("/api/workspace", { packPath: next.packPath, instancePath: next.instancePath });
    setConfig(saved);
    onSave(await getJson<InspectorStatus>("/api/status"));
    return saved;
  }

  return <WorkspaceModal className="workspace-dialog" title="Workspace" titleId="workspace-title" close={close}>
    {!config && !error && <p role="status">Loading workspace…</p>}
    {config && <fieldset disabled={busy}>
      <section className="workspace-fields">
        {([
          ["packPath", "Pack source folder", "Edit the pack files in this folder."],
          ["instancePath", "Running instance folder", "Use the Minecraft folder where you run and test the pack."],
        ] as const).map(([key, label, hint]) => <div key={key} className="workspace-path-field">
          <label htmlFor={key}>{label}</label>
          <div className="path-input">
            <input id={key} aria-describedby={key + "-hint"} value={config[key] ?? ""}
              onChange={(event) => setConfig({ ...config, [key]: event.target.value })} />
            <BrowseButton kind="directory" title={label} startPath={config[key] ?? ""}
              onSelect={(path) => setConfig((current) => current && { ...current, [key]: path })} onError={setError} />
          </div>
          <small id={key + "-hint"}>{hint}</small>
        </div>)}
        <div className="pack-actions">
          <button className="primary-button" onClick={() => void run(async () => { await save(config); setMessage("Workspace saved."); })}>Save paths</button>
          <button disabled={!config.instancePath?.trim()} onClick={() => void run(async () => {
            const saved = await save(config);
            onConnect(await postJson<InspectorStatus>("/api/bridge/connect", { instancePath: saved.instancePath }));
          })}>Connect Bridge</button>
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
          <div className="pack-actions"><button disabled={!jarPath.trim()}>Use client JAR</button></div>
        </form>
      </section>
      <div className="pack-actions">
        <button type="button" onClick={openPrism}>Open Prism Manager</button>
        <button type="button" onClick={openPakku}>Open Pakku Manager</button>
      </div>
    </fieldset>}
    {error && <p className="pack-error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </WorkspaceModal>;
}
