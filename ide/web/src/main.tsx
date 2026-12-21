import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  PROTOCOL_VERSION, RELOAD_SCOPES, type InspectorEvent, type InspectorStatus, type KubeJsInsertRequest, type KubeJsInsertResult, type KubeJsSummary, type Snapshot, type PackContentSummary,
  type CreateVersionRequest, type CreateVersionResult, type ReleaseVersionRequest, type ReleaseVersionResult, type SnapshotMetadata, type RegistryDetail, type ReloadScope, type WorkspaceConfig, type WorkspaceConfigFile,
} from "@lodestone/protocol";
import { Compare, CompareSidebar, getJson, snapshotLabel, type Comparison } from "./compare";
import { Inspector, JsonPane, Scope, VisualEditor, editorModes, type EditorMode } from "./editor";
import { AssetRevision, makeCatalog } from "./visuals";
import { Explorer, Icon, QuickOpen, SearchPane, entryKey, entryName, namespace, registryKinds, registryLabels, type ExplorerKind } from "./workbench";
import { postJson } from "./api";
import { ModCard, ModsSidebar, Progression, ProgressionSidebar, useModAudit, useProgression } from "./pack-views";
import { SetupGate } from "./setup-gate";
import { MenuBar, type Menu } from "./menubar";
import { RunToolbar } from "./run-config";
import { WorkspaceDialog } from "./workspace";
import { PrismDialog } from "./prism-panel";
import { PakkuDialog, pakkuLoaderLabels, usePakku } from "./pakku-panel";
import { errorScript, KubeJsErrors, KubeJsSidebar, type KubeJsFile } from "./kubejs-panel";
import { ConfigsSidebar, ConfigSpecView } from "./configs-panel";
import { itemRuleLists, ObliteratorSidebar, useObliterator, type OpenObliterator } from "./obliterator";
import { WorkspaceFile } from "./workspace-file";
import { Overlay } from "./overlay";
import { BlockstateEditor } from "./blockstate-editor";
import { GitBranchWidget, GitDiff, GitLogPanel, GitPanel, useGit, type GitSelection } from "./git-panel";
import { WorldData, WorldSidebar, type WorldSelection } from "./world-data";
import { VersionDialog } from "./version-dialog";
import { ReleaseDialog } from "./release-dialog";
import "./style.css";
import "./registry-views.css";
import "./pack.css";

interface EntryTab {
  key: string;
  kind: ExplorerKind;
  id: string;
  registry?: string;
  mode: EditorMode;
}

type Panel = "pending" | "overlay" | "git" | "output" | "problems";
const fileKey = "workspace-file";
const sidebarLabels = {
  explorer: "Explorer", search: "Search", compare: "Compare Versions", git: "Source Control",
  mods: "Mods", progression: "Progression", world: "World & Data", kubejs: "KubeJS", configs: "Configs", obliterator: "Item Obliterator",
} as const;
type SidebarView = keyof typeof sidebarLabels;
type DocumentTab = { key: string; label: string } & (
  | { kind: "compare"; comparison: Comparison }
  | { kind: "git"; selection: GitSelection }
  | { kind: "mods"; id: string }
  | { kind: "progression" }
  | { kind: "configs"; modId: string }
  | { kind: "world"; selection: WorldSelection }
);

function makeTab(kind: ExplorerKind, id: string, registry?: string): EntryTab {
  return { key: entryKey(kind, id, registry), kind, id, registry, mode: "Visual" };
}

function describeEvent(event: InspectorEvent) {
  switch (event.type) {
    case "status":
      return `Snapshot ${snapshotLabel(event.payload.snapshot)} · ${event.payload.connection === "live" ? "Live Bridge" : "Offline Cache"}`;
    case "reload_started": return `Reload started · ${event.payload.scope}`;
    case "reload_finished": return event.payload.success
      ? `Reload complete · ${event.payload.scope}`
      : `Reload failed · ${event.payload.scope} ${event.payload.errors.join(" ")}`;
    case "registry_diff":
      return `${registryLabels[event.payload.registry]} · +${event.payload.added.length} ~${event.payload.changed.length} −${event.payload.removed.length}`;
    case "cli_output": return event.payload.message;
    case "log_error": return event.payload.path ? `${event.payload.path} · ${event.payload.message}` : event.payload.message;
  }
}

function App() {
  const [status, setStatus] = useState<InspectorStatus>();
  const [statusError, setStatusError] = useState("");
  const [revision, setRevision] = useState(0);
  const [snapshots, setSnapshots] = useState<SnapshotMetadata[]>([]);
  const [snapshotData, setSnapshotData] = useState<Snapshot>();
  const [snapshotError, setSnapshotError] = useState("");
  const [detailData, setDetailData] = useState<{ key: string; detail?: RegistryDetail; error?: string }>();
  const [tabState, setTabState] = useState<Record<string, { tabs: EntryTab[]; selected: string }>>({});
  const [documents, setDocuments] = useState<DocumentTab[]>([]);
  const [file, setFile] = useState<{ path: string; content: string; root: string; rootKind?: KubeJsFile["root"]; revision: number; reloadScope?: ReloadScope; jumpLine?: number; jumpSeq?: number }>();
  const [fileActive, setFileActive] = useState(false);
  const [fileDirty, setFileDirty] = useState(false);
  const fileRequest = useRef(0);
  const currentFile = useRef({ file, fileDirty });
  currentFile.current = { file, fileDirty };
  const insertingKubeJs = useRef(false);
  const noticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [documentKey, setDocumentKey] = useState<string>();
  const [workspaceRevision, setWorkspaceRevision] = useState(Date.now);
  const [workspaceConfig, setWorkspaceConfig] = useState<WorkspaceConfig>();
  const [packContent, setPackContent] = useState<PackContentSummary>();
  const [packContentError, setPackContentError] = useState("");
  const git = useGit(workspaceRevision);
  const obliterator = useObliterator(workspaceRevision, revision);
  const obliteratorConfig = obliterator.summary?.config;
  const [hideObliteratedPreference, setHideObliterated] = useState<boolean>();
  const hideObliterated = hideObliteratedPreference ??
    (obliterator.summary?.detected === true && !!obliteratorConfig?.blacklisted_items.length);
  const obliteratorFilter = { hideObliterated, obliteratorConfig };
  const toggleObliterated = () => setHideObliterated(!hideObliterated);
  const obliteratorCount = obliteratorConfig
    ? itemRuleLists.reduce((count, [list]) => count + obliteratorConfig[list].length, obliteratorConfig.blacklisted_nbt.length)
    : 0;
  const openObliterator: OpenObliterator = (path, root) => { void openFile(path, true, root); };
  const gitCount = git.status?.files.length ?? 0;
  const [sidebarView, setSidebarView] = useState<SidebarView>("explorer");
  const [visitedViews, setVisitedViews] = useState<SidebarView[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 620);
  const [inspectorOpen, setInspectorOpen] = useState(() => window.innerWidth > 620);
  const [panel, setPanel] = useState<Panel>("pending");
  const [panelOpen, setPanelOpen] = useState(true);
  const [fileFocusRequest, setFileFocusRequest] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const [modal, setModal] = useState<"bridge" | "version" | "release" | "quick" | "prism" | "pakku">();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [output, setOutput] = useState<{ time: string; message: string; error: boolean }[]>([]);
  const activeId = status?.snapshot.id;
  const snapshot = snapshotData?.metadata.id === activeId ? snapshotData : undefined;
  const catalog = useMemo(() => makeCatalog(snapshot), [snapshot]);
  const workspace = (activeId && tabState[activeId]) || { tabs: [], selected: "" };
  const entry = workspace.tabs.find(({ key }) => key === workspace.selected);
  const block = entry?.kind === "blocks" ? snapshot?.blocks?.find(({ id }) => id === entry.id) : undefined;
  const editor = documents.find(({ key }) => key === documentKey);
  const selected = editor?.key ?? (fileActive ? fileKey : entry?.key);
  const mods = useModAudit(revision, workspaceRevision, activeId, sidebarView === "mods" || editor?.kind === "mods");
  const progression = useProgression(JSON.stringify([activeId, workspaceRevision]), revision,
    sidebarView === "progression" || editor?.kind === "progression", editor?.kind === "progression");
  const mod = editor?.kind === "mods" ? mods.entries?.find(({ mod }) => mod.id === editor.id) : undefined;
  const detailKey = JSON.stringify([activeId, entry?.key, revision]);
  const detail = detailData?.key === detailKey ? detailData.detail : undefined;
  const detailError = detailData?.key === detailKey ? detailData.error : undefined;
  const version = status ? snapshotLabel(status.snapshot) : "";
  const pending = status?.pendingChanges ?? [];
  const live = status?.connection === "live";
  const activeEntry = !editor && !fileActive ? entry : undefined;
  const copyId = editor?.kind === "mods" ? editor.id : activeEntry?.id;
  const hasTabs = !!(workspace.tabs.length || file || documents.length);
  const { packPath, instancePath } = workspaceConfig ?? {};
  const pakku = usePakku(workspaceRevision, showOutput, () => setRevision((value) => value + 1));
  const modUpdateCount = pakku.summary?.detected ? pakku.updates?.updateCount ?? 0 : 0;
  const orphanCount = mods.entries?.filter(({ isOrphanLibrary }) => isOrphanLibrary).length ?? 0;
  const modAlertCount = modUpdateCount + orphanCount;

  const [configFiles, setConfigFiles] = useState<WorkspaceConfigFile[]>([]);
  const [configsError, setConfigsError] = useState("");
  const needsConfigFiles = sidebarView === "configs" || editor?.kind === "configs";
  useEffect(() => {
    setConfigFiles([]);
    setConfigsError("");
  }, [workspaceRevision]);
  useEffect(() => {
    if (!needsConfigFiles) return;
    const controller = new AbortController();
    setConfigsError("");
    void getJson<{ files: WorkspaceConfigFile[] }>("/api/configs/files", controller.signal)
      .then(({ files }) => { if (!controller.signal.aborted) setConfigFiles(files); })
      .catch((error: Error) => { if (!controller.signal.aborted) setConfigsError(error.message); });
    return () => controller.abort();
  }, [needsConfigFiles, workspaceRevision, revision]);
  const openConfigFile = (config: WorkspaceConfigFile) => void openFile(config.relativePath, false, config.rootKind);

  const [kubeJs, setKubeJs] = useState<KubeJsSummary>();
  const [kubeJsError, setKubeJsError] = useState("");
  const [kubeJsRevision, setKubeJsRevision] = useState(0);
  const scriptErrors = kubeJs?.errors.filter((error) => {
    const script = errorScript(error, kubeJs.scripts);
    return script && script.root === file?.rootKind && script.relativePath === file.path;
  });
  const kubeJsErrorCount = kubeJs?.errors.length ?? 0;
  const bridgeProblems = output.filter(({ error }) => error);

  useEffect(() => {
    setKubeJs(undefined);
    setKubeJsError("");
  }, [workspaceRevision]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const summary = await getJson<KubeJsSummary>("/api/kubejs", controller.signal);
        if (!controller.signal.aborted) {
          setKubeJs(summary);
          setKubeJsError("");
        }
      } catch (error) {
        if (!controller.signal.aborted) setKubeJsError((error as Error).message);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 5000);
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [workspaceRevision, kubeJsRevision]);

  useEffect(() => {
    const controller = new AbortController();
    void getJson<WorkspaceConfig>("/api/workspace", controller.signal).then((config) => {
      if (!controller.signal.aborted) setWorkspaceConfig(config);
    }).catch(() => {
      if (!controller.signal.aborted) setWorkspaceConfig(undefined);
    });
    return () => controller.abort();
  }, [workspaceRevision]);

  useEffect(() => {
    const controller = new AbortController();
    setPackContent(undefined);
    setPackContentError("");
    void getJson<PackContentSummary>("/api/pack/content", controller.signal).then((content) => {
      if (!controller.signal.aborted) setPackContent(content);
    }).catch(() => {
      if (!controller.signal.aborted) setPackContentError("Could not load pack content.");
    });
    return () => controller.abort();
  }, [workspaceRevision]);

  useEffect(() => {
    if (fileFocusRequest) fileInput.current?.focus();
  }, [fileFocusRequest]);

  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  function openKubeJsFile({ relativePath, root, line }: KubeJsFile) {
    void openFile(relativePath, line !== undefined, root, line);
  }

  async function onKubeJsAction(action: KubeJsInsertRequest) {
    if (insertingKubeJs.current) return;
    insertingKubeJs.current = true;
    setNotice("");
    try {
      const result = await postJson<KubeJsInsertResult>("/api/kubejs/insert", action);
      setKubeJsRevision((value) => value + 1);
      const { file: current, fileDirty: dirty } = currentFile.current;
      const hasDraft = dirty && current?.path === result.relativePath && current.rootKind === result.root;
      const opened = await openFile(result.relativePath, true, result.root, hasDraft ? undefined : result.line);
      const filename = result.relativePath.split("/").at(-1);
      const message = hasDraft
        ? `KubeJS snippet saved to ${filename} on disk. The open draft has unsaved changes.`
        : `KubeJS snippet saved to ${filename}.`;
      setNotice((current) => opened ? message : current || message);
      clearTimeout(noticeTimer.current);
      if (!hasDraft) noticeTimer.current = setTimeout(() => setNotice((current) => current === message ? "" : current), 3500);
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      insertingKubeJs.current = false;
    }
  }

  async function openFile(path: string, refresh = false, rootKind?: KubeJsFile["root"], jumpLine?: number) {
    const { file: current, fileDirty: dirty } = currentFile.current;
    const sameFile = path === current?.path && rootKind === current.rootKind;
    if (sameFile && (!refresh || dirty)) {
      const jumpSeq = ++fileRequest.current;
      if (jumpLine !== undefined) setFile({ ...current, jumpLine, jumpSeq });
      focusTab(fileKey);
      if (window.innerWidth <= 620) setSidebarOpen(false);
      return true;
    }
    if (dirty && !window.confirm("Discard changes to the open file?")) return false;
    const request = ++fileRequest.current;
    setNotice("");
    try {
      const params = new URLSearchParams({ path });
      if (rootKind) params.set("rootKind", rootKind);
      const next = await getJson<Pick<NonNullable<typeof file>, "path" | "root" | "rootKind" | "content" | "reloadScope">>(`/api/file?${params}`);
      if (request !== fileRequest.current) return false;
      if (!dirty && currentFile.current.fileDirty) {
        setNotice("Save or close the edited file before opening another version.");
        return false;
      }
      setFile({ ...next, revision: request, jumpLine, jumpSeq: request });
      setFileDirty(false);
      focusTab(fileKey);
      if (window.innerWidth <= 620) setSidebarOpen(false);
      return true;
    } catch (error) {
      if (request === fileRequest.current) setNotice((error as Error).message);
      return false;
    }
  }

  function log(message: string, error = false) {
    const time = new Date().toLocaleTimeString();
    setOutput((current) => [...current.slice(-199), { time, message, error }]);
  }

  useEffect(() => {
    const controller = new AbortController();
    let socket: WebSocket;
    let retry: ReturnType<typeof setTimeout>;
    let receivedStatus = false;
    function updateStatus(next: InspectorStatus) {
      setStatus(next);
      setStatusError("");
      setRevision((value) => value + 1);
    }
    void getJson<InspectorStatus>("/api/status", controller.signal).then((next) => {
      if (!receivedStatus && !controller.signal.aborted) {
        updateStatus(next);
        log(describeEvent({ type: "status", payload: next }));
      }
    }).catch(() => {
      if (!receivedStatus && !controller.signal.aborted) setStatusError("Local server unavailable");
    });

    const events = new URL("/events", window.location.href);
    events.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    function connect() {
      socket = new WebSocket(events);
      socket.onopen = () => log("Connected to the local event stream.");
      socket.onmessage = ({ data }) => {
        const event = JSON.parse(data) as InspectorEvent;
        log(describeEvent(event), event.type === "log_error" || (event.type === "cli_output" && event.payload.stream === "stderr") || (event.type === "reload_finished" && !event.payload.success));
        if (event.type === "status") {
          receivedStatus = true;
          updateStatus(event.payload);
        }
        if (event.type === "reload_started") setNotice("Reload in progress.");
        if (event.type === "reload_finished")
          setNotice(event.payload.success ? "Reload complete." : event.payload.errors.join(" ") || "Reload failed.");
        if (event.type === "log_error") setNotice(event.payload.message);
      };
      socket.onclose = () => {
        if (controller.signal.aborted) return;
        log("Event stream closed. Reconnecting…");
        setStatus((current) => current && { ...current, connection: "offline" });
        retry = setTimeout(connect, 2000);
      };
    }
    connect();
    return () => { controller.abort(); clearTimeout(retry); socket.close(); };
  }, []);

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setModal((current) => current === "quick" ? undefined : current ?? "quick");
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void getJson<SnapshotMetadata[]>("/api/snapshots", controller.signal).then((next) => {
      if (!controller.signal.aborted) setSnapshots(next);
    }).catch(() => {
      if (!controller.signal.aborted) setNotice("Could not load snapshots.");
    });
    if (activeId) {
      setSnapshotError("");
      void getJson<Snapshot>("/api/snapshot", controller.signal).then((next) => {
        if (!controller.signal.aborted && next.metadata.id === activeId) setSnapshotData(next);
      }).catch(() => {
        if (!controller.signal.aborted) setSnapshotError("Could not load the snapshot.");
      });
    }
    return () => controller.abort();
  }, [activeId, revision]);

  useEffect(() => {
    if (!activeId || !entry || entry.kind === "blocks" || !entry.id) return;
    const controller = new AbortController();
    const params = entry.registry ? `?${new URLSearchParams({ registry: entry.registry })}` : "";
    void getJson<RegistryDetail>(
      `/api/registry/${entry.kind}/${encodeURIComponent(entry.id)}${params}`, controller.signal,
    ).then((next) => {
      if (!controller.signal.aborted) setDetailData({ key: detailKey, detail: next });
    }).catch(() => {
      if (!controller.signal.aborted) setDetailData({ key: detailKey, error: "Could not load entry details." });
    });
    return () => controller.abort();
  }, [entry?.kind, entry?.id, entry?.registry, activeId, detailKey]);

  function updateTabs(id: string, update: (current: typeof workspace) => typeof workspace) {
    setTabState((current) => ({
      ...current,
      [id]: update(current[id] ?? (id === activeId ? workspace : { tabs: [], selected: "" })),
    }));
  }

  function openTab(id: string, tab: EntryTab) {
    updateTabs(id, (current) => ({
      tabs: current.tabs.some(({ key }) => key === tab.key) ? current.tabs : [...current.tabs, tab],
      selected: tab.key,
    }));
    setFileActive(false);
    setDocumentKey(undefined);
  }

  const select = (kind: ExplorerKind, id: string, registry?: string) => {
    if (activeId) {
      openTab(activeId, makeTab(kind, id, registry));
      if (window.innerWidth <= 620) {
        setSidebarOpen(false);
        setInspectorOpen(false);
      }
    }
  };

  function openGitDiff(selection: GitSelection) {
    const { path, commit, shortHash, staged } = selection;
    openDocument({ key: JSON.stringify(["git", path, commit ?? null, staged ?? false]), kind: "git", selection,
      label: `${path.split("/").at(-1)} (${commit ? shortHash ?? commit.slice(0, 7) : "Diff"})` });
  }

  function openDocument(tab: DocumentTab) {
    setDocuments((tabs) => tabs.some(({ key }) => key === tab.key) ? tabs : [...tabs, tab]);
    setDocumentKey(tab.key);
    setFileActive(false);
    if (window.innerWidth <= 620) setSidebarOpen(false);
  }

  function openProgression() {
    openDocument({ key: "progression", kind: "progression", label: "Progression Graph" });
  }

  function openMod(id: string, label: string) {
    openDocument({ key: JSON.stringify(["mods", id]), kind: "mods", id, label });
  }

  function openPrism() {
    setModal("prism");
  }

  function openPakku() {
    setModal("pakku");
  }

  function focusTab(key: string) {
    setFileActive(key === fileKey);
    const isDocument = documents.some((tab) => tab.key === key);
    setDocumentKey(isDocument ? key : undefined);
    if (key !== fileKey && !isDocument && activeId) {
      updateTabs(activeId, (current) => ({ ...current, selected: key }));
    }
  }

  function closeTab(key: string) {
    if (key === fileKey) {
      if (fileDirty && !window.confirm("Discard changes to the open file?")) return;
      fileRequest.current++;
      setFile(undefined);
      setFileDirty(false);
      setFileActive(false);
      return;
    }
    if (documents.some((tab) => tab.key === key)) {
      setDocuments((tabs) => tabs.filter((tab) => tab.key !== key));
      if (documentKey === key) setDocumentKey(documents.find((tab) => tab.key !== key)?.key);
      return;
    }
    if (!activeId) return;
    updateTabs(activeId, (current) => {
      const index = current.tabs.findIndex((tab) => tab.key === key);
      const tabs = current.tabs.filter((tab) => tab.key !== key);
      return { tabs, selected: current.selected === key ? (tabs[index] ?? tabs[index - 1])?.key ?? "" : current.selected };
    });
  }

  function closeAllTabs() {
    if (fileDirty && !window.confirm("Discard changes to the open file?")) return;
    fileRequest.current++;
    setFile(undefined);
    setFileDirty(false);
    setFileActive(false);
    setDocuments([]);
    setDocumentKey(undefined);
    setTabState({});
  }

  function setMode(mode: EditorMode) {
    if (activeId && entry) updateTabs(activeId, (current) => ({
      ...current, tabs: current.tabs.map((tab) => tab.key === entry.key ? { ...tab, mode } : tab),
    }));
  }

  async function switchSnapshot(id: string, tab?: EntryTab) {
    setBusy(true);
    setNotice("");
    try {
      if (id !== activeId) {
        setStatus(await postJson<InspectorStatus>("/api/snapshots/active", { id }));
      }
      if (tab) openTab(id, tab);
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function freezeSnapshot(value: string) {
    await postJson("/api/snapshots", { versionLabel: value });
    setNotice("Saved " + value.trim() + ".");
    log("Saved snapshot " + value.trim() + ".");
    setRevision((current) => current + 1);
    setModal(undefined);
  }

  async function createVersion(request: CreateVersionRequest) {
    const result = await postJson<CreateVersionResult>("/api/versions/create", request);
    refreshWorkspace(result.status);
    setNotice(`Created version ${result.version}.`);
    log(`Created version ${result.version}.`);
    setModal(undefined);
  }

  async function releaseVersion(request: ReleaseVersionRequest) {
    showOutput();
    setBusy(true);
    try {
      const result = await postJson<ReleaseVersionResult>("/api/versions/release", request);
      refreshWorkspace(result.status);
      const message = `Released version ${result.version}.`;
      setNotice(message);
      log(message);
      setModal((current) => current === "release" ? undefined : current);
    } catch (error) {
      setNotice((error as Error).message);
      setRevision((value) => value + 1);
      void git.refresh();
      throw error;
    } finally {
      setBusy(false);
    }
  }

  async function reload(scope: "CLIENT_ASSETS" | "SERVER_DATA") {
    setBusy(true);
    setNotice("Sending reload request.");
    try {
      const result = await postJson<{ success?: boolean; errors?: string[] } | undefined>("/api/reload", { scope });
      if (result?.success !== undefined)
        setNotice(result.success ? "Reload complete." : result.errors?.join(" ") || "Reload failed.");
    } catch (error) {
      setNotice((error as Error).message);
      log((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  }

  function showSidebar(next: SidebarView, toggle = false) {
    setSidebarOpen(!(toggle && sidebarView === next && sidebarOpen));
    setSidebarView(next);
    setVisitedViews((views) => views.includes(next) ? views : [...views, next]);
    if (window.innerWidth <= 620) setInspectorOpen(false);
  }

  function showPending() {
    setPanelOpen(!(panelOpen && panel === "pending"));
    setPanel("pending");
  }

  function refreshWorkspace(next: InspectorStatus) {
    setSnapshots([]);
    setStatus(next);
    setStatusError("");
    setRevision((value) => value + 1);
    setWorkspaceRevision((value) => value + 1);
    setDocuments((tabs) => tabs.filter(({ kind }) => kind !== "git"));
    if (editor?.kind === "git") setDocumentKey(undefined);
  }

  async function runWorkspaceAction(action: "rescan" | "sync-overrides") {
    setBusy(true);
    setNotice("");
    try {
      if (action === "rescan") {
        refreshWorkspace(await postJson<InspectorStatus>("/api/workspace/rescan", {}));
        setNotice("Pack scan complete.");
      } else {
        const { copied } = await postJson<{ copied: number }>("/api/workspace/sync-overrides", {});
        setWorkspaceRevision((value) => value + 1);
        setRevision((value) => value + 1);
        setNotice(`Copied ${copied} override files.`);
      }
    } catch (error) {
      setNotice((error as Error).message);
      log((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  }

  async function copyActiveId() {
    if (!copyId) return;
    try {
      await navigator.clipboard.writeText(copyId);
      setNotice("Copied ID.");
    } catch {
      setNotice("Could not copy the ID.");
    }
  }

  function showOutput() {
    setPanel("output");
    setPanelOpen(true);
  }

  const connection = statusError || (live ? "Live Bridge" : status ? "Offline Cache" : "Connecting");
  const commands = [
    ...(Object.keys(sidebarLabels) as SidebarView[]).map((view) => ({
      name: `Show ${sidebarLabels[view]}`, run: () => showSidebar(view),
    })),
    { name: "Show Pending Changes", run: () => { setPanel("pending"); setPanelOpen(true); } },
    { name: "Show Static Overlays", run: () => { setPanel("overlay"); setPanelOpen(true); } },
    { name: "Show Bridge Output", run: () => { setPanel("output"); setPanelOpen(true); } },
    { name: "Toggle Inspector", run: () => setInspectorOpen((value) => !value) },
    ...(entry && !fileActive && !editor ? editorModes.map((mode) => ({ name: `Show ${mode} Editor`, run: () => setMode(mode) })) : []),
  ];

  const menus: Menu[] = [
    { label: "File", items: [
      { label: "Quick Open...", shortcut: "Ctrl+K", run: () => setModal("quick") },
      { label: "Open Workspace File...", run: () => {
        setPanel("pending");
        setPanelOpen(true);
        setFileFocusRequest((request) => request + 1);
      } },
      null,
      { label: "Close Active Tab", disabled: !selected, run: () => { if (selected) closeTab(selected); } },
      { label: "Close All Tabs", disabled: !hasTabs, run: closeAllTabs },
    ] },
    { label: "Edit", items: [
      { label: "Search Registries", run: () => showSidebar("search") },
      { label: "Copy Active ID", disabled: !copyId, run: copyActiveId },
      null,
      ...editorModes.map((mode) => ({ label: `${mode} Mode`, disabled: !activeEntry, run: () => setMode(mode) })),
    ] },
    { label: "View", items: [
      ...(Object.keys(sidebarLabels) as SidebarView[]).map((view) => ({
        label: sidebarLabels[view], run: () => showSidebar(view),
      })),
      null,
      { label: "Toggle Left Sidebar", run: () => setSidebarOpen((value) => !value) },
      { label: "Toggle Right Inspector", run: () => setInspectorOpen((value) => !value) },
      { label: "Toggle Bottom Panel", run: () => setPanelOpen((value) => !value) },
    ] },
    { label: "Workspace", items: [
      { label: "Workspace Settings...", run: () => setModal("bridge") },
      { label: "Prism Launcher...", run: openPrism },
      { label: "Pakku...", run: openPakku },
      { label: "Git Source Control", run: () => showSidebar("git") },
      { label: "Item Obliterator", run: () => showSidebar("obliterator") },
      null,
      { label: "Rescan Pack & JARs", disabled: busy || !(packPath || instancePath), run: () => runWorkspaceAction("rescan") },
      { label: "New Version...", disabled: busy || !activeId, run: () => setModal("version") },
      { label: "Release Version...", disabled: busy || git.busy || !activeId || !git.status?.branch || !git.status.commits.length,
        run: () => setModal("release") },
      null,
      { label: "Sync Pakku Overrides", disabled: busy || !packPath || !instancePath || packPath === instancePath,
        run: () => runWorkspaceAction("sync-overrides") },
      { label: "Reload Server Data (/reload)", disabled: busy || !live, run: () => reload("SERVER_DATA") },
      { label: "Reload Client Assets", disabled: busy || !live, run: () => reload("CLIENT_ASSETS") },
    ] },
  ];

  return <AssetRevision.Provider value={`${workspaceRevision}-${live}`}><div className="workbench">
    <header className="title-bar">
      <div className="brand"><Icon name="brand" /><strong>Lodestone</strong></div>
      <MenuBar menus={menus} />
      <button className="command-button" aria-label="Quick Open" onClick={() => setModal("quick")}><Icon name="search" />
        <span>Search items, tags, recipes...</span><kbd>Ctrl+K</kbd></button>
      <div className="title-actions">
        <select aria-label="Active snapshot" title="Active snapshot" value={activeId ?? ""} disabled={busy || !snapshots.length}
          onChange={(event) => void switchSnapshot(event.target.value)}>
          {status && !snapshots.some(({ id }) => id === activeId) && <option value={activeId}>{version}</option>}
          {!status && <option value="">Snapshots</option>}
          {snapshots.map((item) => <option key={item.id} value={item.id}>{snapshotLabel(item)}{item.frozen ? " (frozen)" : ""}</option>)}
        </select>
        <button disabled={!activeId || busy} onClick={() => setModal("version")} title="Create a new version">New Version</button>
        <RunToolbar showOutput={showOutput} log={log} />
        <span className="title-connection" title={connection} role="img" aria-label={connection}><span className={`status-dot ${live ? "live" : ""}`} /></span>
        <button className="icon-button" aria-label="Toggle Inspector" aria-pressed={inspectorOpen}
          title="Toggle Inspector" onClick={() => setInspectorOpen(!inspectorOpen)}><Icon name="inspector" /></button>
        <button className="icon-button" aria-label="Toggle Bottom Panel" aria-pressed={panelOpen}
          title="Toggle Bottom Panel" onClick={() => setPanelOpen(!panelOpen)}><Icon name="panel" /></button>
      </div>
    </header>
    <div className="workspace">
      <nav className="activity-bar" aria-label="Workbench views">
        {(Object.keys(sidebarLabels) as SidebarView[]).map((view) => <button key={view}
          aria-label={view === "git" ? `Source Control, ${gitCount} changed files` : view === "mods" && modAlertCount > 0
            ? `Mods, ${modUpdateCount} updates, ${orphanCount} orphan libraries` : view === "kubejs" && kubeJsErrorCount > 0
            ? `KubeJS, ${kubeJsErrorCount} script errors` : view === "obliterator" && obliteratorCount > 0
            ? `Item Obliterator, ${obliteratorCount} rules` : sidebarLabels[view]}
          title={sidebarLabels[view]} aria-pressed={sidebarOpen && sidebarView === view}
          onClick={() => {
            showSidebar(view, true);
            if (view === "progression" && editor?.kind !== "progression" && window.innerWidth > 620) openProgression();
          }}><Icon name={view} />
          {view === "git" && gitCount > 0 && <span className="activity-count">{gitCount}</span>}
          {view === "mods" && modAlertCount > 0 && <span className="activity-count">{modAlertCount}</span>}
          {view === "obliterator" && obliteratorCount > 0 && <span className="activity-count">{obliteratorCount}</span>}
          {view === "kubejs" && kubeJsErrorCount > 0 && <span className="activity-count kubejs-count">{kubeJsErrorCount}</span>}
        </button>)}
        <button aria-label={`Pending Changes (${pending.length})`} title="Pending Changes"
          aria-pressed={panelOpen && panel === "pending"} onClick={showPending}><Icon name="pending" />
          {!!pending.length && <span className="activity-count">{pending.length}</span>}</button>
      </nav>
      <aside className="left-sidebar" aria-label={sidebarLabels[sidebarView]} hidden={!sidebarOpen}>
        <div className="sidebar-heading">{sidebarLabels[sidebarView]}</div>
        <div className="sidebar-view" hidden={sidebarView !== "explorer"}>
          <Explorer {...obliteratorFilter} stackGroups={packContent?.stackGroups} toggleObliterated={toggleObliterated} snapshot={snapshot} active={selected} catalog={catalog} select={select}
            loading={!!activeId && !snapshotError} error={snapshotError || statusError} />
        </div>
        {visitedViews.includes("search") && <div className="sidebar-view" hidden={sidebarView !== "search"}>
          <SearchPane {...obliteratorFilter} key={activeId} activeId={activeId} revision={revision} catalog={catalog} select={select}
            visible={sidebarOpen && sidebarView === "search"} />
        </div>}
        {visitedViews.includes("compare") && <div className="sidebar-view" hidden={sidebarView !== "compare"}>
          <CompareSidebar key={status?.snapshot.parentSnapshotId} snapshots={snapshots} activeId={activeId} revision={revision} open={(comparison) => {
            const name = (id: string) => snapshots.find((snapshot) => snapshot.id === id)?.versionLabel ?? id;
            const label = comparison.view === "diff" ? "Compare" : "Changelog";
            openDocument({ key: JSON.stringify(["compare", comparison]), kind: "compare", comparison,
              label: `${label} · ${name(comparison.baseId)} → ${name(comparison.targetId)}` });
          }} />
        </div>}
        {visitedViews.includes("git") && <div className="sidebar-view" hidden={sidebarView !== "git"}>
          <GitPanel key={workspaceRevision} git={git} openWorkspace={() => setModal("bridge")}
            openFile={async (path) => { await openFile(path, true); }} showOutput={showOutput}
            openRelease={busy || !activeId ? undefined : () => setModal("release")}
            selected={editor?.kind === "git" ? editor.selection : undefined}
            openDiff={openGitDiff} />
        </div>}
        {visitedViews.includes("mods") && <div className="sidebar-view" hidden={sidebarView !== "mods"}>
          <ModsSidebar key={packPath} {...mods} pakku={pakku} activeId={editor?.kind === "mods" && !fileActive ? editor.id : undefined} open={openMod} />
        </div>}
        {visitedViews.includes("progression") && <div className="sidebar-view" hidden={sidebarView !== "progression"}>
          <ProgressionSidebar state={progression} catalog={catalog} open={openProgression} />
        </div>}
        {visitedViews.includes("kubejs") && <div className="sidebar-view" hidden={sidebarView !== "kubejs"}>
          <KubeJsSidebar key={workspaceRevision} summary={kubeJs} error={kubeJsError} canCreate={!!(packPath || instancePath)}
            active={fileActive && file?.rootKind ? { relativePath: file.path, root: file.rootKind } : undefined}
            open={openKubeJsFile} onCreate={(created) => {
              setKubeJsRevision((value) => value + 1);
              openKubeJsFile(created);
            }} />
        </div>}
        {visitedViews.includes("configs") && <div className="sidebar-view" hidden={sidebarView !== "configs"}>
          <ConfigsSidebar key={workspaceRevision} files={configFiles} snapshot={snapshot} error={configsError}
            active={fileActive ? configFiles.find((config) => config.relativePath === file?.path && config.rootKind === file.rootKind) : undefined}
            openFile={openConfigFile} openMod={(modId, label) =>
              openDocument({ key: JSON.stringify(["configs", modId]), kind: "configs", modId, label })} />
        </div>}
        {visitedViews.includes("obliterator") && <div className="sidebar-view" hidden={sidebarView !== "obliterator"}>
          <ObliteratorSidebar key={workspaceRevision} state={obliterator} catalog={catalog} select={select}
            open={openObliterator} canCreate={!!(packPath || instancePath)}
            canSync={!!(packPath && instancePath && packPath !== instancePath)} />
        </div>}
        {visitedViews.includes("world") && <div className="sidebar-view" hidden={sidebarView !== "world"}>
          <WorldSidebar snapshot={snapshot} packs={packContent?.packs} packError={packContentError} error={snapshotError || statusError} open={(selection) =>
            openDocument({ key: JSON.stringify(["world", selection.view, selection.kind, selection.id]),
              kind: "world", selection, label: selection.label })} />
        </div>}
      </aside>
      <main className="editor-stack" aria-label="Editor workbench">
        <div className="editor-tabs" aria-label="Open editors">
          {workspace.tabs.map((tab) => <EditorTab key={tab.key} id={tab.key} icon={tab.kind}
            label={entryName(tab.id)} title={tab.registry ? `${tab.id} · ${tab.registry}` : tab.id}
            active={tab.key === selected} focus={focusTab} close={closeTab} />)}
          {file && <EditorTab id={fileKey} icon="explorer" label={`${file.path.split("/").at(-1)}${fileDirty ? " •" : ""}`}
            title={file.path} active={fileActive} focus={focusTab} close={closeTab} />}
          {documents.map((tab) => <EditorTab key={tab.key} id={tab.key} icon={tab.kind} label={tab.label}
            title={tab.kind === "git" ? tab.selection.path : tab.label} active={tab.key === selected} focus={focusTab} close={closeTab} />)}
        </div>
        <div className="editor-document" hidden={!!editor || fileActive}>
          {entry && <>
            <div className="breadcrumb-bar">
              <div className="crumbs" aria-label="Entry path"><span>{version}</span><Icon name="chevron" />
                <span>{namespace(entry.id)}</span><Icon name="chevron" /><span>{entry.kind}</span>
                <Icon name="chevron" /><span>{entryName(entry.id)}</span></div>
              <div className="pills editor-modes" aria-label="Editor mode">
                {editorModes.map((mode) => <button key={mode} aria-pressed={entry.mode === mode} onClick={() => setMode(mode)}>{mode}</button>)}
              </div>
            </div>
            {entry.kind === "blocks"
              ? block ? <BlockstateEditor key={JSON.stringify([activeId, entry.key])} block={block} mode={entry.mode}
                visible={!editor && !fileActive} /> : <p className="pane-message">
                  {snapshot ? "Block not found in this snapshot." : snapshotError || "Loading block…"}
                </p>
              : detail ? <div className={`editor-content mode-${entry.mode.toLowerCase()}`}>
              {entry.mode !== "JSON" && <VisualEditor obliterator={obliterator} detail={detail} kind={entry.kind} catalog={catalog} select={select}
                onKubeJsAction={packPath || instancePath ? onKubeJsAction : undefined} />}
              {entry.mode !== "Visual" && <JsonPane key={entry.key} entry={detail.entry} />}
            </div> : <p className="pane-message" role={detailError ? "alert" : "status"}>{detailError ?? "Loading entry…"}</p>}
          </>}
          {!entry && <div className="empty-editor"><Icon name="brand" /><p>
            {statusError || snapshotError || (!snapshot && "Loading snapshot…") || "Open an entry from Explorer or Quick Open."}
          </p></div>}
        </div>
        {file && <div className="file-document" hidden={!fileActive}>
          <WorkspaceFile key={JSON.stringify([file.root, file.path, file.revision])} {...file} canReload={live && (file.reloadScope === "SERVER_DATA" || file.reloadScope === "CLIENT_ASSETS")}
            scriptErrors={scriptErrors} onDirty={setFileDirty} onSaved={() => {
              setKubeJsRevision((value) => value + 1);
              if (file.path.split("/").at(-1) === "item_obliterator.json5") obliterator.refresh();
            }} />
        </div>}
        {editor?.kind === "git" && <GitDiff key={editor.key} selection={editor.selection} git={git}
          openFile={async (path) => { await openFile(path, true); }} />}
        {editor?.kind === "mods" && <div className="pack-document mod-document">
          {mod ? <ModCard key={editor.key} entry={mod} entries={mods.entries ?? []} icons={mods.icons}
            onSave={mods.onSave} pakku={pakku} open={openMod} /> : <p className="pane-message"
            role={mods.error ? "alert" : "status"}>{mods.error ?? (mods.entries ? "Mod not found in this snapshot." : "Loading mod…")}</p>}
        </div>}
        {editor?.kind === "world" && <WorldData key={editor.key} selection={editor.selection} snapshot={snapshot}
          packs={packContent?.packs} packError={packContentError} error={snapshotError || statusError} catalog={catalog} select={select} />}
        {editor?.kind === "configs" && <ConfigSpecView key={editor.key} modId={editor.modId} name={editor.label}
          specs={snapshot?.configSpecs ?? []} files={configFiles} openFile={openConfigFile} />}
        {editor?.kind === "progression" && <Progression hideObliterated={hideObliterated} toggleObliterated={toggleObliterated} obliterator={obliterator} state={progression} catalog={catalog} select={select} />}
        {editor?.kind === "compare" && <div className="compare-document">
          <Compare key={editor.key} {...editor.comparison} revision={revision}
            onSelect={(id, kind, entryId, registry) => void switchSnapshot(id, makeTab(kind, entryId, registry))} />
        </div>}
      </main>
      {inspectorOpen && <aside className="right-sidebar" aria-label="References and metadata">
        <div className="sidebar-heading">References &amp; Metadata</div>
        <div className="sidebar-scroll">
          {detail && entry && entry.kind !== "blocks" && !editor && !fileActive
            ? <Inspector obliterator={obliterator} openObliterator={openObliterator} detail={detail} kind={entry.kind} catalog={catalog} select={select}
              openKubeJsFile={openKubeJsFile} kubeJsRevision={`${workspaceRevision}:${kubeJsRevision}`}
              onKubeJsAction={packPath || instancePath ? onKubeJsAction : undefined} />
            : <p className="pane-message">{editor?.kind === "compare" ? "Open a changed entry to view its references." : "Select an entry to view its references."}</p>}
        </div>
      </aside>}
    </div>
    {panelOpen && <section className="bottom-panel" aria-label="Bottom Panel">
      <div className="panel-tabs">
        <button aria-pressed={panel === "pending"} onClick={() => setPanel("pending")}>Pending Changes <span>{pending.length}</span></button>
        <button aria-pressed={panel === "overlay"} onClick={() => setPanel("overlay")}>Overlay</button>
        <button aria-pressed={panel === "git"} onClick={() => setPanel("git")}>Git</button>
        <button aria-pressed={panel === "output"} onClick={() => setPanel("output")}>Bridge Output</button>
        <button aria-pressed={panel === "problems"} onClick={() => setPanel("problems")}>Problems <span>{bridgeProblems.length + kubeJsErrorCount}</span></button>
        <button className="icon-button panel-close" aria-label="Close Bottom Panel" title="Close Bottom Panel"
          onClick={() => setPanelOpen(false)}><Icon name="close" /></button>
      </div>
      <div className={panel === "git" ? "panel-body git-panel-body" : "panel-body"}>
        {panel === "pending" && <PendingChanges fileInput={fileInput} status={status} busy={busy} reload={reload} openFile={async (path) => { await openFile(path); }} />}
        {panel === "overlay" && <Overlay revision={revision} live={live} />}
        {panel === "git" && <GitLogPanel key={workspaceRevision} git={git} openDiff={openGitDiff} />}
        {panel === "output" && <BridgeOutput output={output} empty="Waiting for Bridge events." />}
        {panel === "problems" && <>
          {!!kubeJs?.errors.length && <KubeJsErrors errors={kubeJs.errors} scripts={kubeJs.scripts} open={openKubeJsFile} />}
          {(bridgeProblems.length > 0 || !kubeJsErrorCount) && <BridgeOutput output={bridgeProblems} empty="No problems reported." />}
        </>}
      </div>
    </section>}
    <footer className="status-bar">
      <span className="connection"><span className={`status-dot ${live ? "live" : ""}`} />{connection}</span>
      {status && <><span>{version}</span><span>MC {status.snapshot.minecraftVersion}
        {status.snapshot.loader && ` · ${pakkuLoaderLabels[status.snapshot.loader]}`}</span></>}
      <GitBranchWidget key={workspaceRevision} git={git} showOutput={showOutput}
        openLog={() => { setPanel("git"); setPanelOpen(true); }}
        openRelease={busy || !activeId ? undefined : () => setModal("release")} />
      {status?.sample && <span>Sample</span>}
      <span className="status-fill" />
      {snapshot && <span className="registry-summary">{[...registryKinds, "blocks" as const].map((kind) =>
        `${snapshot[kind]?.length ?? 0} ${kind === "blocks" ? "Blocks" : registryLabels[kind]}`).join(" · ")}</span>}
      <span>{new Set(pending.map(({ scope }) => scope)).size} reload scopes</span>
      <span>UTF-8</span><span>Protocol v{status?.snapshot.protocolVersion ?? PROTOCOL_VERSION}</span>
    </footer>
    {notice && <div className="notice" role="status">{notice}<button className="icon-button" aria-label="Dismiss message"
      onClick={() => setNotice("")}><Icon name="close" /></button></div>}
    {modal === "quick" && <QuickOpen {...obliteratorFilter} close={() => setModal(undefined)} commands={commands}
      activeId={activeId} revision={revision} catalog={catalog} select={select} />}
    {modal === "version" && <VersionDialog current={version} isRepo={git.status?.isRepo === true}
      hasManifest={pakku.summary?.hasManifest === true} close={() => setModal(undefined)}
      create={createVersion} freeze={freezeSnapshot} />}
    {modal === "release" && git.status && <ReleaseDialog current={status?.snapshot.versionLabel ?? ""}
      git={git.status} close={() => setModal(undefined)} release={releaseVersion} />}
    {modal === "prism" && <PrismDialog close={() => setModal(undefined)} live={live} linkedPath={instancePath}
      refreshRequest={workspaceRevision} onWorkspaceChange={refreshWorkspace} onCommand={showOutput} />}
    {modal === "pakku" && <PakkuDialog key={packPath} close={() => setModal(undefined)}
      pakku={pakku} instancePath={instancePath} openWorkspace={() => setModal("bridge")}
      openSidebar={() => { setModal(undefined); showSidebar("mods"); }} />}
    {modal === "bridge" && <WorkspaceDialog close={() => setModal(undefined)}
      openPrism={openPrism}
      openPakku={openPakku}
      onSave={refreshWorkspace}
      onConnect={(next) => {
        setStatus(next);
        log(describeEvent({ type: "status", payload: next }));
        setModal(undefined);
      }} />}
  </div></AssetRevision.Provider>;
}

function EditorTab({ id, icon, label, title, active, focus, close }: {
  id: string; icon: ExplorerKind | SidebarView | "folder"; label: string; title: string; active: boolean;
  focus: (id: string) => void; close: (id: string) => void;
}) {
  const tab = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) tab.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  return <div ref={tab} className={`editor-tab ${active ? "active" : ""}`}>
    <button className="tab-focus" title={title} aria-current={active ? "true" : undefined} onClick={() => focus(id)}>
      <Icon name={icon} /><span>{label}</span></button>
    <button className="icon-button tab-close" title="Close editor" aria-label={`Close ${label}`} onClick={() => close(id)}>
      <Icon name="close" /></button>
  </div>;
}

function PendingChanges({ status, busy, reload, openFile, fileInput }: {
  fileInput: React.RefObject<HTMLInputElement | null>;
  openFile: (path: string) => Promise<void>;
  status?: InspectorStatus; busy: boolean; reload: (scope: "CLIENT_ASSETS" | "SERVER_DATA") => Promise<void>;
}) {
  const [path, setPath] = useState("");
  const changes = status?.pendingChanges ?? [];
  const paths = (scope: ReloadScope) => changes.filter((change) => change.scope === scope);
  return <>
    <form className="open-workspace-file" onSubmit={(event) => {
      event.preventDefault();
      void openFile(path.trim());
    }}>
      <input ref={fileInput} aria-label="Workspace file path" placeholder="Relative file path" value={path} onChange={(event) => setPath(event.target.value)} />
      <button disabled={!path.trim()}>Open File</button>
    </form>
    {!changes.length && <p className="pane-message">No pending changes.</p>}
    {RELOAD_SCOPES.map((scope) => {
      const group = paths(scope);
      const canReload = status?.connection === "live" && (scope === "CLIENT_ASSETS" || scope === "SERVER_DATA");
      if (!group.length && !canReload) return null;
      return <section className="change-group" key={scope}>
        <div className="change-heading"><Scope scope={scope} /><span>{group.length}</span>
          {canReload && <button disabled={busy} onClick={() => void reload(scope)}>
            {scope === "CLIENT_ASSETS" ? "Reload Client" : "Reload Server"}</button>}</div>
        {group.length > 0 && <ul>{group.map(({ path }, index) => <li key={`${path}:${index}`}>{/\.jar$/i.test(path) ? <code>{path}</code> : <button onClick={() => void openFile(path)}><code>{path}</code></button>}</li>)}</ul>}
      </section>;
    })}
  </>;
}

function BridgeOutput({ output, empty }: {
  output: { time: string; message: string; error: boolean }[]; empty: string;
}) {
  const console = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    const element = console.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [output]);
  return <div className="console" ref={console} onScroll={(event) => {
    const element = event.currentTarget;
    follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
  }}>
    {output.map(({ time, message, error }, index) => <div className={error ? "error-log" : ""} key={index}><time>{time}</time> {message}</div>)}
    {!output.length && <p>{empty}</p>}
  </div>;
}

createRoot(document.getElementById("root")!).render(<SetupGate><App /></SetupGate>);
