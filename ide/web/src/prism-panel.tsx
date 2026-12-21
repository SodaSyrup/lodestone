import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CliActionResult, CreatePrismInstanceRequest, InspectorStatus, PrismGroupSummary, PrismInstance, WorkspaceConfig } from "@lodestone/protocol";
import { getJson } from "./compare";
import { postJson } from "./api";
import { BrowseButton } from "./browse-button";

type PrismList = { root: string | null; groups: PrismGroupSummary[] };
const instancesUrl = "/api/prism/instances";

export async function launchPrismInstance(dir: string) {
  const result = await postJson<CliActionResult | { ok: true; running: true }>("/api/cli/prism/launch", { instanceDir: dir });
  if (!result.ok) throw new Error(result.stderr.trim() || `Prism exited with code ${result.exitCode}.`);
}

export function installPrismBridge(dir: string) {
  return postJson<{ installed: true; jarPath: string }>(instancesUrl + "/install-bridge", { dir });
}

function isLinked(instance: PrismInstance, root: string | null, linkedPath?: string | null) {
  const folder = `${root}/instances/${instance.id}`;
  return linkedPath === instance.instancePath || (root !== null &&
    [folder, folder + "/minecraft", folder + "/.minecraft"].some((path) => path === linkedPath));
}

function memory(fields: FormData, key: string) {
  const value = fields.get(key);
  return value ? Number(value) : undefined;
}

function InstanceForm({ instance, group, groups, busy, close, save }: {
  instance?: PrismInstance;
  group: string | null;
  groups: PrismGroupSummary[];
  busy: boolean;
  close: () => void;
  save: (fields: FormData, group: string) => void;
}) {
  const [groupChoice, setGroupChoice] = useState(group ? ":" + group : "");
  const nameInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameInput.current?.focus();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    save(fields, groupChoice === "new" ? String(fields.get("newGroup")).trim() : groupChoice.slice(1));
  }

  return <form className="prism-form" onSubmit={submit}>
    <div className="prism-row">
      <h3>{instance ? "Configure Instance" : "Create New Instance"}</h3>
      <button type="button" onClick={close}>Close</button>
    </div>
    <fieldset disabled={busy}>
      <label>{instance ? "Display Name" : "Name"}
        <input ref={nameInput} name="name" defaultValue={instance?.name} required maxLength={80} />
      </label>
      {!instance && <>
        <label>Minecraft Version<input name="minecraftVersion" defaultValue="1.21.1" required /></label>
        <label>Loader<select name="loader"><option value="neoforge">NeoForge</option><option value="fabric">Fabric</option></select></label>
        <label>Loader Version<input name="loaderVersion" placeholder="Recommended version" /></label>
      </>}
      <label>Prism Group<select value={groupChoice} onChange={(event) => setGroupChoice(event.target.value)}>
        <option value="">Ungrouped</option>
        {groups.map(({ name }) => name && <option key={name} value={":" + name}>{name}</option>)}
        <option value="new">New group</option>
      </select></label>
      {groupChoice === "new" && <label>New Group Name<input name="newGroup" maxLength={80} required /></label>}
      <div className="prism-memory">
        <label>Min RAM (MB)<input name="minMemoryMb" type="number" min={1} step={1} defaultValue={instance?.minMemoryMb} /></label>
        <label>Max RAM (MB)<input name="maxMemoryMb" type="number" min={1} step={1} defaultValue={instance?.maxMemoryMb} /></label>
      </div>
      {instance ? <>
        <label>Java Path<input name="javaPath" defaultValue={instance.javaPath} /></label>
        <label>Notes<textarea name="notes" rows={4} defaultValue={instance.notes} /></label>
      </> : <>
        <label className="prism-check"><input name="installBridge" type="checkbox" />Install Lodestone Bridge Mod</label>
        <label className="prism-check"><input name="linkAsActive" type="checkbox" />Link as Active Instance</label>
      </>}
      <button className="primary-button">{instance ? "Save Instance Settings" : "Create Instance"}</button>
    </fieldset>
  </form>;
}

export function PrismPanel({ active, live, linkedPath, createRequest, refreshRequest, onWorkspaceChange, onCommand }: {
  active: boolean;
  live: boolean;
  linkedPath?: string | null;
  createRequest: number;
  refreshRequest: number;
  onWorkspaceChange: (status: InspectorStatus) => void;
  onCommand: () => void;
}) {
  const [list, setList] = useState<PrismList>();
  const [settings, setSettings] = useState<{ root: string; executable: string }>();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<string | null>();
  const [editor, setEditor] = useState<{ mode: "create"; key: number } | { mode: "edit"; id: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void getJson<WorkspaceConfig>("/api/workspace", controller.signal).then((config) => {
      setSettings({ root: config.prismRoot ?? "", executable: config.prismExecutable ?? "" });
    }).catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void getJson<PrismList>(instancesUrl, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setList(next);
      setFilter((group) => next.groups.some(({ name }) => name === group) ? group : undefined);
    })
      .catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [refreshRequest]);

  useEffect(() => {
    if (createRequest) setEditor({ mode: "create", key: createRequest });
  }, [createRequest]);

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

  async function refresh() {
    const next = await getJson<PrismList>(instancesUrl);
    setList(next);
    setFilter((group) => next.groups.some(({ name }) => name === group) ? group : undefined);
  }

  async function saveInstance(fields: FormData, group: string) {
    const draft = { name: String(fields.get("name")), group };
    const minMemoryMb = memory(fields, "minMemoryMb");
    const maxMemoryMb = memory(fields, "maxMemoryMb");
    if (editor?.mode === "edit" && instance) {
      const javaPath = String(fields.get("javaPath"));
      const notes = String(fields.get("notes"));
      await postJson(instancesUrl + "/update", {
        dir: instance.id, ...draft,
        minMemoryMb: minMemoryMb === instance.minMemoryMb ? undefined : minMemoryMb,
        maxMemoryMb: maxMemoryMb === instance.maxMemoryMb ? undefined : maxMemoryMb,
        javaPath: javaPath === (instance.javaPath ?? "") ? undefined : javaPath,
        notes: notes === (instance.notes ?? "") ? undefined : notes,
      });
      setMessage("Instance settings saved.");
    } else {
      const request: CreatePrismInstanceRequest = {
        ...draft, minMemoryMb, maxMemoryMb,
        minecraftVersion: String(fields.get("minecraftVersion")),
        loader: fields.get("loader") === "fabric" ? "fabric" : "neoforge",
        loaderVersion: String(fields.get("loaderVersion")).trim() || undefined,
        installBridge: fields.has("installBridge"), linkAsActive: fields.has("linkAsActive"),
      };
      const created = await postJson<PrismInstance>(instancesUrl, request);
      if (request.linkAsActive) onWorkspaceChange(await getJson<InspectorStatus>("/api/status"));
      setSearch("");
      setFilter(undefined);
      setMessage(`Created ${created.name}.`);
    }
    setEditor(undefined);
    await refresh();
  }

  const groups = list?.groups ?? [];
  const currentGroup = editor?.mode === "edit" ? groups.find(({ instances }) => instances.some(({ id }) => id === editor.id)) : undefined;
  const instance = editor?.mode === "edit" ? currentGroup?.instances.find(({ id }) => id === editor.id) : undefined;
  const query = search.trim().toLowerCase();
  const shown = groups.filter(({ name }) => filter === undefined || name === filter)
    .map(({ name, instances }) => ({ name, instances: instances.filter((item) =>
      [item.name, item.id, name, item.loader, item.minecraftVersion].some((value) => value?.toLowerCase().includes(query))) }))
    .filter(({ instances }) => instances.length);

  return <section className="prism-panel" aria-label="Prism Launcher" hidden={!active}>
    <form className="prism-settings" onSubmit={(event) => {
      event.preventDefault();
      if (!settings) return;
      void run(async () => {
        const saved = await postJson<WorkspaceConfig>("/api/workspace", {
          prismRoot: settings.root || null, prismExecutable: settings.executable || null,
        });
        setSettings({ root: saved.prismRoot ?? "", executable: saved.prismExecutable ?? "" });
        setEditor(undefined);
        await refresh();
        setMessage("Prism settings saved.");
      });
    }}>
      <label htmlFor="prism-data-directory">Prism Data Directory</label>
      <div className="path-input">
        <input id="prism-data-directory" value={settings?.root ?? ""} placeholder={list?.root ?? "Auto-detect"}
          disabled={!settings || busy}
          onChange={(event) => setSettings({ root: event.target.value, executable: settings?.executable ?? "" })} />
        <BrowseButton kind="directory" title="Prism Data Directory" startPath={settings?.root || list?.root || ""}
          onSelect={(root) => setSettings((current) => ({ root, executable: current?.executable ?? "" }))} onError={setError} />
      </div>
      <label htmlFor="prism-executable">Prism Executable</label>
      <input id="prism-executable" value={settings?.executable ?? ""} placeholder="Auto-detect (e.g. prismlauncher)"
        disabled={!settings || busy}
        onChange={(event) => setSettings({ root: settings?.root ?? "", executable: event.target.value })} />
      <div className="prism-actions">
        <button disabled={!settings || busy}>Save Settings</button>
        <button type="button" disabled={busy} onClick={() => void run(refresh)}>Refresh</button>
      </div>
    </form>
    {error && <p className="pack-error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <div className="prism-content">
      <div className="prism-list">
        <div className="prism-row">
          <input type="search" aria-label="Filter Prism instances" placeholder="Search instances" value={search}
            onChange={(event) => setSearch(event.target.value)} />
          <button type="button" aria-expanded={editor?.mode === "create"} disabled={busy}
            onClick={() => setEditor(editor?.mode === "create" ? undefined : { mode: "create", key: 0 })}>Create New Instance</button>
        </div>
        {!!groups.length && <div className="pills prism-actions" aria-label="Prism group filters">
          <button aria-pressed={filter === undefined} onClick={() => setFilter(undefined)}>All groups</button>
          {groups.map(({ name }) => <button key={name ?? ""} aria-pressed={filter === name}
            onClick={() => setFilter(name)}>{name ?? "Ungrouped"}</button>)}
        </div>}
        {!list && !error && <p role="status">Loading Prism instances…</p>}
        {list && !shown.length && <p>{list.root ? "No matching Prism instances." : "Set the Prism Data Directory to find instances."}</p>}
        {shown.map(({ name, instances }) => <section key={name ?? ""} className="prism-group">
          <h3>{name ?? "Ungrouped"}</h3>
          {instances.map((item) => {
            const linked = isLinked(item, list?.root ?? null, linkedPath);
            return <article className="prism-instance" key={item.id} aria-label={item.name} title={item.instancePath}>
              <strong>{item.name}</strong>
              <div className="prism-actions">
                {item.minecraftVersion && <span className="change-badge">Minecraft {item.minecraftVersion}</span>}
                {item.loader && <span className="change-badge">{item.loader === "fabric" ? "Fabric" : "NeoForge"} {item.loaderVersion}</span>}
                <span className="change-badge">{name ?? "Ungrouped"}</span>
                {linked && <span className="change-badge added">Linked</span>}
                {linked && live && <span className="change-badge added">Bridge Active</span>}
                {item.bridgeInstalled && <span className="change-badge">Bridge Installed</span>}
              </div>
              <div className="prism-actions">
                <button disabled={busy || linked} onClick={() => void run(async () => {
                  await postJson("/api/workspace", { instancePath: item.instancePath });
                  onWorkspaceChange(await getJson<InspectorStatus>("/api/status"));
                  setMessage(`Linked ${item.name}.`);
                })}>Link</button>
                <button disabled={busy} onClick={() => void run(async () => {
                  onCommand();
                  await launchPrismInstance(item.id);
                  setMessage("Prism launch requested.");
                })}>Launch</button>
                <button disabled={busy || !item.loader} onClick={() => void run(async () => {
                  await installPrismBridge(item.id);
                  await refresh();
                  setMessage(`Bridge installed in ${item.name}.`);
                })}>Install Bridge</button>
                <button disabled={busy} aria-expanded={instance?.id === item.id}
                  onClick={() => setEditor({ mode: "edit", id: item.id })}>Configure</button>
              </div>
            </article>;
          })}
        </section>)}
      </div>
      {(editor?.mode === "create" || instance) && <InstanceForm
        key={editor?.mode === "create" ? `create-${editor.key}` : instance?.id}
        instance={instance} group={currentGroup?.name ?? null} groups={groups} busy={busy}
        close={() => setEditor(undefined)} save={(fields, group) => void run(() => saveInstance(fields, group))} />}
    </div>
  </section>;
}
