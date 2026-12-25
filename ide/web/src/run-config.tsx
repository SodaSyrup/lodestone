import { Icon } from "./workbench";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { PrismListResponse, WorkspaceConfig, RunConfig, RunConfigExecutionResult, RunConfigKind, RunConfigState } from "@lodestone/protocol";
import { postJson } from "./api";
import { getJson } from "./compare";
import { isLinked } from "./prism-panel";

const endpoint = "/api/run-configs";
const kindLabels: Record<RunConfigKind, string> = {
  prism_launch: "Launch Prism Instance",
  sync_and_reload: "Sync Overrides + Reload",
  pakku: "Pakku CLI",
  rescan: "Rescan Pack & JARs",
  custom_command: "Custom Command",
};

export function RunToolbar({ showOutput, log }: {
  showOutput: () => void;
  log: (message: string, error?: boolean) => void;
}) {
  const [state, setState] = useState<RunConfigState>();
  const [editing, setEditing] = useState(false);
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const active = state?.configs.find(({ id }) => id === state.activeId);

  useEffect(() => {
    const controller = new AbortController();
    void getJson<RunConfigState>(endpoint, controller.signal).then(setState).catch((error: Error) => {
      if (!controller.signal.aborted) setLoadError(error.message);
    });
    return () => controller.abort();
  }, []);

  async function save(next: RunConfigState) {
    setState(await postJson<RunConfigState>(endpoint, next));
  }

  async function select(id: string) {
    if (!state) return;
    setSaving(true);
    try {
      await save({ ...state, activeId: id });
    } catch (error) {
      showOutput();
      log((error as Error).message, true);
    } finally {
      setSaving(false);
    }
  }

  async function run() {
    if (!active) return;
    setRunning(true);
    showOutput();
    log(`Starting ${active.name}.`);
    try {
      const result = await postJson<RunConfigExecutionResult>(endpoint + "/execute", { id: active.id });
      log(`${result.name}: ${result.message}`, !result.ok);
    } catch (error) {
      log(`${active.name}: ${(error as Error).message}`, true);
    } finally {
      setRunning(false);
    }
  }

  const startLabel = active ? `${running ? "Running" : "Run"}: ${active.name}` : "Start configuration";
  return <div className="run-toolbar" role="group" aria-label="Run configurations" aria-busy={running}>
    <select aria-label="Run configuration" title={loadError || active?.name || "Run configuration"}
      value={state?.activeId ?? ""} disabled={running || saving || !state?.configs.length}
      onChange={(event) => void select(event.target.value)}>
      {!state?.configs.length && <option value="">{loadError ? "Load failed" : state ? "No configurations" : "Loading…"}</option>}
      {state?.configs.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select>
    <button className="run-start" type="button" aria-label={startLabel} title={startLabel}
      disabled={!active || running || saving} onClick={() => void run()}>{running ? "…" : <Icon name="play" />}</button>
    <button type="button" aria-label="Edit Configurations" title="Edit Configurations"
      disabled={!state || running || saving} onClick={() => setEditing(true)}><Icon name="settings" /></button>
    {editing && state && <RunConfigDialog state={state} save={save} close={() => setEditing(false)} />}
  </div>;
}

export function RunConfigDialog({ state, save, close }: {
  state: RunConfigState;
  save: (state: RunConfigState) => Promise<void>;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [configs, setConfigs] = useState(state.configs);
  const [selectedId, setSelectedId] = useState(state.activeId);
  const [argumentsText, setArgumentsText] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [prism, setPrism] = useState<{ list: PrismListResponse; workspace: WorkspaceConfig }>();
  const selected = configs.find(({ id }) => id === selectedId);
  useEffect(() => { dialog.current?.showModal(); }, []);

  const showPrism = selected?.kind === "prism_launch";
  useEffect(() => {
    if (!showPrism) return;
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.all([
      getJson<PrismListResponse>("/api/prism/instances", signal),
      getJson<WorkspaceConfig>("/api/workspace", signal),
    ]).then(([list, workspace]) => {
      if (!signal.aborted) setPrism({ list, workspace });
    }).catch(() => {});
    return () => controller.abort();
  }, [showPrism]);

  const prismInstance = prism?.list.groups.flatMap(({ instances }) => instances).find((instance) =>
    selected?.instanceDir
      ? selected.instanceDir === instance.id || isLinked(instance, prism.list.root, selected.instanceDir)
      : isLinked(instance, prism.list.root, prism.workspace.instancePath));

  function update(patch: Partial<RunConfig>) {
    setConfigs((current) => current.map((item) => item.id === selectedId ? { ...item, ...patch } : item));
  }

  function add() {
    const id = crypto.randomUUID();
    setConfigs([...configs, { id, name: "New Configuration", kind: "rescan" }]);
    setSelectedId(id);
  }

  function remove() {
    const next = configs.filter(({ id }) => id !== selectedId);
    setConfigs(next);
    setSelectedId(next[0]?.id ?? "");
  }

  function argumentsEditor(config: RunConfig, field: "args" | "pakkuArgs") {
    const key = config.id + "/" + field;
    return <label>Arguments (JSON list)
      <textarea rows={3} spellCheck={false} placeholder={'["argument", "another argument"]'}
        value={argumentsText[key] ?? (config[field]?.length ? JSON.stringify(config[field]) : "")}
        onChange={(event) => setArgumentsText({ ...argumentsText, [key]: event.target.value })} />
    </label>;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const next = configs.map((config) => {
        if (!config.name.trim()) throw new Error("Enter a name for each configuration.");
        if (config.kind !== "pakku" && config.kind !== "custom_command") return config;
        const field = config.kind === "pakku" ? "pakkuArgs" : "args";
        const input = argumentsText[config.id + "/" + field];
        if (input === undefined) return config;
        let args: unknown;
        try {
          args = input.trim() ? JSON.parse(input) : [];
        } catch {
          throw new Error(`${config.name}: Enter arguments as a JSON list of strings.`);
        }
        if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) {
          throw new Error(`${config.name}: Enter arguments as a JSON list of strings.`);
        }
        return { ...config, [field]: args };
      });
      const activeId = next.some(({ id }) => id === state.activeId) ? state.activeId : selectedId;
      await save({ activeId, configs: next });
      close();
    } catch (error) {
      setError((error as Error).message);
      setSaving(false);
    }
  }

  return <dialog className="run-config-dialog" ref={dialog} onClose={close}
    onCancel={(event) => { if (saving) event.preventDefault(); }} aria-labelledby="run-config-title">
    <form onSubmit={submit}>
      <header className="workspace-modal-header">
        <h2 id="run-config-title">Edit run configurations</h2>
        <button type="button" className="icon-button" disabled={saving} aria-label="Close dialog" onClick={close}><Icon name="close" /></button>
      </header>
      <fieldset disabled={saving} className="run-config-layout">
        <div className="run-config-nav">
          <div className="run-config-list" aria-label="Configurations">
            {configs.map(({ id, name }) => <button type="button" key={id} aria-pressed={id === selectedId}
              title={name} onClick={() => setSelectedId(id)}>{name || "Unnamed configuration"}</button>)}
          </div>
          <div className="run-config-list-actions">
            <button type="button" onClick={add} disabled={configs.length >= 100}>+ Add</button>
            <button type="button" onClick={remove} disabled={!selected}>Delete</button>
          </div>
        </div>
        {selected ? <div className="run-config-fields">
          <label>Name
            <input required maxLength={80} value={selected.name} onChange={(event) => update({ name: event.target.value })} />
          </label>
          <label>Kind
            <select value={selected.kind} onChange={(event) => {
              const kind = event.target.value as RunConfigKind;
              setConfigs(configs.map((item) => item.id === selectedId ? { id: item.id, name: item.name, kind } : item));
              setArgumentsText(Object.fromEntries(Object.entries(argumentsText).filter(([key]) =>
                key !== selectedId + "/args" && key !== selectedId + "/pakkuArgs")));
            }}>
              {Object.entries(kindLabels).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
            </select>
          </label>
          {selected.kind === "prism_launch" && <>
            <label>Prism instance folder
              <input maxLength={255} placeholder="Use the workspace instance" value={selected.instanceDir ?? ""}
                onChange={(event) => update({ instanceDir: event.target.value || undefined })} />
            </label>
            <label>Boot directly into world
              <input list="run-config-worlds" placeholder={prism?.workspace.prismDefaultWorld ?? "New World"}
                value={selected.world ?? ""} onChange={(event) => update({ world: event.target.value || undefined })} />
            </label>
            <datalist id="run-config-worlds">
              {prismInstance?.worlds.map((world) => <option key={world} value={world} />)}
            </datalist>
            <label className="run-config-check">
              <input type="checkbox" checked={selected.background ?? false}
                onChange={(event) => update({ background: event.target.checked })} />
              Run in background
            </label>
            <label className="run-config-check">
              <input type="checkbox" checked={selected.syncBeforeLaunch ?? true}
                onChange={(event) => update({ syncBeforeLaunch: event.target.checked })} />
              Sync pack and update bridge before launch
            </label>
          </>}
          {selected.kind === "sync_and_reload" && <label>Reload scope
            <select value={selected.reloadScope ?? "SERVER_DATA"}
              onChange={(event) => update({ reloadScope: event.target.value as RunConfig["reloadScope"] })}>
              <option value="SERVER_DATA">Server data</option>
              <option value="CLIENT_ASSETS">Client assets</option>
            </select>
          </label>}
          {selected.kind === "pakku" && <>
            <label>Pakku action
              <select value={selected.pakkuAction ?? "fetch"}
                onChange={(event) => update({ pakkuAction: event.target.value as RunConfig["pakkuAction"] })}>
                <option value="fetch">Fetch</option>
                <option value="update">Update</option>
                <option value="export">Export</option>
              </select>
            </label>
            {argumentsEditor(selected, "pakkuArgs")}
          </>}
          {selected.kind === "custom_command" && <>
            <label>Executable
              <input required spellCheck={false} value={selected.command ?? ""}
                onChange={(event) => update({ command: event.target.value })} />
            </label>
            {argumentsEditor(selected, "args")}
            <label>Working folder
              <select value={selected.cwd ?? "pack"}
                onChange={(event) => update({ cwd: event.target.value as RunConfig["cwd"] })}>
                <option value="pack">Pack folder</option>
                <option value="instance">Instance folder</option>
              </select>
            </label>
          </>}
        </div> : <p>Add a configuration to set what the Start button runs.</p>}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" disabled={saving} onClick={close}>Cancel</button>
        <button className="primary-button" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
      </div>
    </form>
  </dialog>;
}
