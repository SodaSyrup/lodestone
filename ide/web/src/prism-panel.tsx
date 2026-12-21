import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CliActionResult, CreatePrismInstanceRequest, InspectorStatus, PakkuSummary, PakkuSyncResult, PrismInstance, PrismListResponse, WorkspaceConfig } from "@lodestone/protocol";
import { getJson } from "./compare";
import { postJson } from "./api";
import { BrowseButton } from "./browse-button";

import { WorkspaceModal } from "./workspace";

const prismTabs = [["instances", "Instances"], ["create", "Create Test Instance"]] as const;
const instancesUrl = "/api/prism/instances";

export async function launchPrismInstance(dir: string, world?: string, background?: boolean) {
  const result = await postJson<CliActionResult | { ok: true; running: true }>("/api/cli/prism/launch", { instanceDir: dir, world, background });
  if (!result.ok) throw new Error(result.stderr.trim() || `Prism exited with code ${result.exitCode}.`);
}

export function installPrismBridge(dir: string) {
  return postJson<{ installed: true; jarPath: string }>(instancesUrl + "/install-bridge", { dir });
}

export function isLinked(instance: PrismInstance, root: string | null, linkedPath?: string | null) {
  const folder = `${root}/instances/${instance.id}`;
  return linkedPath === instance.instancePath || (root !== null &&
    [folder, folder + "/minecraft", folder + "/.minecraft"].some((path) => path === linkedPath));
}

function memory(fields: FormData, key: string) {
  const value = fields.get(key);
  return value ? Number(value) : undefined;
}

function InstanceForm({ instance, group, packDefaults, pakkuDetected, busy, close, save }: {
  instance?: PrismInstance;
  group: string | null;
  packDefaults?: { minecraftVersion: string; loader: "neoforge" | "fabric"; loaders: Record<string, string> };
  pakkuDetected?: boolean;
  busy: boolean;
  close: () => void;
  save: (fields: FormData, group: string) => void;
}) {
  const initialLoader = packDefaults?.loader ?? "neoforge";
  const [selectedLoader, setSelectedLoader] = useState<"neoforge" | "fabric">(initialLoader);
  const [loaderVersion, setLoaderVersion] = useState(packDefaults?.loaders[initialLoader] ?? "");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    save(fields, String(fields.get("group")).trim());
  }

  return <form className="prism-form" onSubmit={submit}>
    <div className="prism-row">
      <h3>{instance ? "Configure Instance" : "Create Test Instance"}</h3>
      {instance && <button type="button" onClick={close}>Close</button>}
    </div>
    <fieldset disabled={busy}>
      <label>{instance ? "Display Name" : "Name"}
        <input name="name" defaultValue={instance?.name} required maxLength={80} />
      </label>
      {!instance && <>
        <label>Minecraft Version<input name="minecraftVersion" defaultValue={packDefaults?.minecraftVersion ?? "1.21.1"} required /></label>
        <label>Loader<select name="loader" value={selectedLoader} onChange={(event) => {
          const next = event.target.value === "fabric" ? "fabric" : "neoforge";
          setSelectedLoader(next);
          setLoaderVersion(packDefaults?.loaders[next] ?? "");
        }}><option value="neoforge">NeoForge</option><option value="fabric">Fabric</option></select></label>
        <label>Loader Version<input name="loaderVersion" value={loaderVersion}
          onChange={(event) => setLoaderVersion(event.target.value)} placeholder="Recommended version" /></label>
      </>}
      <label>Prism Group
        <input name="group" list="prism-groups" defaultValue={group ?? ""} placeholder="Ungrouped" maxLength={80} />
      </label>
      <div className="prism-memory">
        <label>Min RAM (MB)<input name="minMemoryMb" type="number" min={1} step={1} defaultValue={instance?.minMemoryMb} /></label>
        <label>Max RAM (MB)<input name="maxMemoryMb" type="number" min={1} step={1} defaultValue={instance?.maxMemoryMb} /></label>
      </div>
      {instance ? <>
        <label>Java Path<input name="javaPath" defaultValue={instance.javaPath} /></label>
        <label>Notes<textarea name="notes" rows={4} defaultValue={instance.notes} /></label>
      </> : <>
        {pakkuDetected && <label className="prism-check"><input name="installPakkuMods" type="checkbox" defaultChecked />Install Pakku Mods &amp; Overrides</label>}
        <label className="prism-check"><input name="installBridge" type="checkbox" defaultChecked />Install Lodestone Bridge Mod</label>
        <label className="prism-check"><input name="linkAsActive" type="checkbox" defaultChecked />Link as Active Instance</label>
      </>}
      <button className="primary-button">{instance ? "Save Instance Settings" : "Create Instance"}</button>
    </fieldset>
  </form>;
}

export function PrismDialog({ close, live, linkedPath, refreshRequest, onWorkspaceChange, onCommand }: {
  close: () => void;
  live: boolean;
  linkedPath?: string | null;
  refreshRequest: number;
  onWorkspaceChange: (status: InspectorStatus) => void;
  onCommand: () => void;
}) {
  const [list, setList] = useState<PrismListResponse>();
  const [settings, setSettings] = useState<WorkspaceConfig>();
  const [pakku, setPakku] = useState<PakkuSummary>();
  const [testGroup, setTestGroup] = useState<string | null>(null);
  const [tab, setTab] = useState<(typeof prismTabs)[number][0]>("instances");
  const tabList = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [editor, setEditor] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      getJson<WorkspaceConfig>("/api/workspace", controller.signal),
      getJson<PakkuSummary>("/api/pakku", controller.signal).catch(() => undefined),
    ]).then(([config, pack]) => {
      if (controller.signal.aborted) return;
      setSettings(config);
      setTestGroup(config.prismTestGroup ?? null);
      if (pack) setPakku(pack);
    }).catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void getJson<PrismListResponse>(instancesUrl, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setList(next);
    })
      .catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [refreshRequest]);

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
    const next = await getJson<PrismListResponse>(instancesUrl);
    setList(next);
  }

  async function saveInstance(fields: FormData, group: string) {
    const draft = { name: String(fields.get("name")), group };
    const minMemoryMb = memory(fields, "minMemoryMb");
    const maxMemoryMb = memory(fields, "maxMemoryMb");
    if (tab === "instances" && instance) {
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
        installPakkuMods: fields.has("installPakkuMods"),
      };
      if (request.installPakkuMods) onCommand();
      const created = await postJson<PrismInstance & { sync?: PakkuSyncResult }>(instancesUrl, request);
      if (request.linkAsActive) onWorkspaceChange(await getJson<InspectorStatus>("/api/status"));
      setSearch("");
      setTab("instances");
      setMessage(`Created ${created.name}.`);
      if (created.sync?.failed.length) setError(`Pack sync had ${created.sync.failed.length} failures. See Bridge Output for details.`);
    }
    setEditor(undefined);
    await refresh();
  }

  const groups = list?.groups ?? [];
  const linkedInstance = groups.flatMap(({ instances }) => instances)
    .find((item) => isLinked(item, list?.root ?? null, linkedPath ?? settings?.instancePath));
  const currentGroup = groups.find(({ instances }) => instances.some(({ id }) => id === editor));
  const instance = currentGroup?.instances.find(({ id }) => id === editor);
  const query = search.trim().toLowerCase();
  const shown = testGroup
    ? groups.filter(({ name }) => name === testGroup)
      .map(({ name, instances }) => ({ name, instances: instances.filter((item) =>
        [item.name, item.id, name, item.loader, item.minecraftVersion].some((value) => value?.toLowerCase().includes(query))) }))
      .filter(({ instances }) => instances.length)
    : [];

  function changeSetting(key: "prismExecutable" | "prismRoot" | "prismTestGroup" | "prismDefaultWorld", value: string) {
    setSettings((current) => current && { ...current, [key]: value });
  }

  return <WorkspaceModal className="manager-dialog" title="Prism Launcher" titleId="prism-title" close={close}>
    <form className="prism-settings" onSubmit={(event) => {
      event.preventDefault();
      if (!settings) return;
      void run(async () => {
        const saved = await postJson<WorkspaceConfig>("/api/workspace", {
          prismRoot: settings.prismRoot || null,
          prismExecutable: settings.prismExecutable || null,
          prismTestGroup: settings.prismTestGroup || null,
          prismDefaultWorld: settings.prismDefaultWorld?.trim() || null,
          autoConnectBridge: settings.autoConnectBridge !== false,
        });
        setSettings(saved);
        setTestGroup(saved.prismTestGroup ?? null);
        setEditor(undefined);
        await refresh();
        setMessage("Prism settings saved.");
      });
    }}>
      <h3>Prism Launcher Settings</h3>
      <fieldset disabled={!settings || busy}>
        <label htmlFor="prism-executable">Prism Executable</label>
        <div className="prism-setting">
          <div className="prism-path-input">
            <input id="prism-executable" value={settings?.prismExecutable ?? ""}
              placeholder={list?.detectedExecutable ?? "Prism executable path"}
              aria-describedby="prism-detected-executable"
              onChange={(event) => changeSetting("prismExecutable", event.target.value)} />
            <BrowseButton kind="file" title="Prism Executable" startPath={settings?.prismExecutable || list?.detectedExecutable || ""}
              onSelect={(path) => changeSetting("prismExecutable", path)} onError={setError} />
            <button type="button" disabled={!list?.detectedExecutable} onClick={() => {
              if (list?.detectedExecutable) changeSetting("prismExecutable", list.detectedExecutable);
            }}>Use Detected</button>
          </div>
          <small id="prism-detected-executable">{list && (list.detectedExecutable
            ? `Auto-detected: ${list.detectedExecutable}` : "No executable detected.")}</small>
        </div>
        <label htmlFor="prism-data-directory">Prism Data Directory</label>
        <div className="prism-setting">
          <div className="path-input">
            <input id="prism-data-directory" value={settings?.prismRoot ?? ""}
              placeholder={list?.detectedRoot ?? "Prism data directory"}
              aria-describedby="prism-detected-root"
              onChange={(event) => changeSetting("prismRoot", event.target.value)} />
            <BrowseButton kind="directory" title="Prism Data Directory" startPath={settings?.prismRoot || list?.detectedRoot || ""}
              onSelect={(path) => changeSetting("prismRoot", path)} onError={setError} />
          </div>
          <small id="prism-detected-root">{list && (list.detectedRoot
            ? `Auto-detected: ${list.detectedRoot}` : "No data directory detected.")}</small>
        </div>
        <label htmlFor="prism-test-group">Test Instance Group</label>
        <input id="prism-test-group" list="prism-groups" value={settings?.prismTestGroup ?? ""} maxLength={80}
          placeholder="Lodestone Test" onChange={(event) => changeSetting("prismTestGroup", event.target.value)} />
        <label htmlFor="prism-auto-connect">Auto-connect Bridge when Minecraft starts</label>
        <div>
          <input type="checkbox" id="prism-auto-connect" checked={settings?.autoConnectBridge !== false}
            onChange={(event) => {
              const autoConnectBridge = event.target.checked;
              setSettings((current) => current && { ...current, autoConnectBridge });
            }} />
        </div>
        <label htmlFor="prism-default-world">Default Test World</label>
        <input id="prism-default-world" list="prism-default-worlds" value={settings?.prismDefaultWorld ?? ""}
          placeholder="World folder name" onChange={(event) => changeSetting("prismDefaultWorld", event.target.value)} />
        <div className="prism-actions">
          <button>Save Prism Settings</button>
          <button type="button" onClick={() => void run(refresh)}>Refresh</button>
        </div>
      </fieldset>
      <small>If Prism Launcher is already open, restart it to see new or moved groups.</small>
    </form>
    <datalist id="prism-default-worlds">
      {linkedInstance?.worlds.map((world) => <option key={world} value={world} />)}
    </datalist>
    <datalist id="prism-groups">
      {groups.map(({ name }) => name && <option key={name} value={name} />)}
    </datalist>
    {error && <p className="pack-error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <div className="manager-tabs" role="tablist" aria-label="Prism instance management" ref={tabList}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === "Home" ? "instances" : event.key === "End" ? "create"
          : tab === "instances" ? "create" : "instances";
        setTab(next);
        tabList.current?.querySelector<HTMLButtonElement>(`#prism-tab-${next}`)?.focus();
      }}>
      {prismTabs.map(([id, label]) => <button key={id} type="button" id={`prism-tab-${id}`}
        role="tab" aria-selected={tab === id} aria-controls={`prism-pane-${id}`} tabIndex={tab === id ? 0 : -1}
        onClick={() => setTab(id)}>{label}</button>)}
    </div>
    <div id="prism-pane-instances" role="tabpanel" aria-labelledby="prism-tab-instances" hidden={tab !== "instances"}>
      <div className="prism-content">
        <div className="prism-list">
          <div className="prism-row">
            <input type="search" aria-label="Filter Prism instances" placeholder="Search instances" value={search}
              onChange={(event) => setSearch(event.target.value)} />
          </div>
          {!list && !error && <p role="status">Loading Prism instances…</p>}
          {list && !testGroup && <p>Set a Test Instance Group above to view relevant instances.</p>}
          {list && testGroup && !shown.length && <p>{list.root ? `No instances in group "${testGroup}".` : "Set the Prism Data Directory to find instances."}</p>}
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
                  {item.bridgeInstalled && <span className={item.bridgeOutdated ? "change-badge bridge-outdated" : "change-badge"}>
                    {item.bridgeOutdated ? "Bridge Outdated" : "Bridge Installed"}
                  </span>}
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
                    if (item.bridgeOutdated) await refresh();
                    setMessage("Prism launch requested.");
                  })}>Launch</button>
                  <button disabled={busy || !item.loader} onClick={() => void run(async () => {
                    await installPrismBridge(item.id);
                    await refresh();
                    setMessage(`Bridge installed in ${item.name}.`);
                  })}>{item.bridgeOutdated ? "Update Bridge" : "Install Bridge"}</button>
                  {pakku?.detected && <button disabled={busy} onClick={() => void run(async () => {
                    onCommand();
                    close();
                    await postJson<PakkuSyncResult>(instancesUrl + "/sync-pack", { dir: item.id });
                    if (linked) onWorkspaceChange(await getJson<InspectorStatus>("/api/status"));
                  })}>Sync Pack</button>}
                  <button disabled={busy} aria-expanded={instance?.id === item.id}
                    onClick={() => setEditor(item.id)}>Configure</button>
                </div>
                {item.worlds.length > 0 && <form className="prism-actions" onSubmit={(event) => {
                  event.preventDefault();
                  const world = String(new FormData(event.currentTarget).get("world"));
                  void run(async () => {
                    onCommand();
                    await launchPrismInstance(item.id, world, true);
                    if (item.bridgeOutdated) await refresh();
                    setMessage(`Requested background launch of "${world}".`);
                  });
                }}>
                  <select name="world" aria-label={`World for ${item.name}`} disabled={busy}>
                    {item.worlds.map((world) => <option key={world} value={world}>{world}</option>)}
                  </select>
                  <button disabled={busy}>Boot World</button>
                </form>}
              </article>;
            })}
          </section>)}
        </div>
        {instance && <InstanceForm key={instance.id} instance={instance} group={currentGroup?.name ?? null} busy={busy}
          close={() => setEditor(undefined)} save={(fields, group) => void run(() => saveInstance(fields, group))} />}
      </div>
    </div>
    <div id="prism-pane-create" role="tabpanel" aria-labelledby="prism-tab-create" hidden={tab !== "create"}>
      {tab === "create" && (() => {
        const loaders = pakku?.loaders ?? {};
        const defaultLoader = loaders.fabric && !loaders.neoforge ? "fabric" : "neoforge";
        const packDefaults = {
          minecraftVersion: pakku?.mcVersions?.[0] ?? "1.21.1",
          loader: defaultLoader as "neoforge" | "fabric",
          loaders,
        };
        const formKey = `${testGroup ?? ""}|${packDefaults.minecraftVersion}|${defaultLoader}|${loaders[defaultLoader] ?? ""}`;
        return <InstanceForm key={formKey} group={testGroup} packDefaults={packDefaults} pakkuDetected={pakku?.detected} busy={busy || !settings}
          close={() => setTab("instances")} save={(fields, group) => void run(() => saveInstance(fields, group))} />;
      })()}
    </div>
  </WorkspaceModal>;
}
