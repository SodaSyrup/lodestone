import { SyncPanel, useSyncChanges } from "./sync-panel";
import { HandbookSidebar, HandbookBookEditor, useHandbook } from "./handbook-editor";
import type { HandbookEntry } from "@lodestone/protocol";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  PROTOCOL_VERSION, RELOAD_SCOPES, type BridgeCommandResult, type InspectorEvent, type InspectorStatus, type KubeJsInsertRequest, type KubeJsInsertResult, type KubeJsSummary, type RecipeEntry, type Snapshot, type PackContentSummary,
  type CreateVersionRequest, type CreateVersionResult, type ReleaseVersionRequest, type ReleaseVersionResult, type SnapshotMetadata, type RegistryDetail, type ReloadScope, type WorkspaceConfig, type WorkspaceConfigFile,
} from "@lodestone/protocol";
import { Compare, CompareSidebar, getJson, snapshotLabel, type Comparison } from "./compare";
import { Inspector, JsonPane, Scope, VisualEditor, editorModes, type EditorMode } from "./editor";
import { AssetRevision, makeCatalog } from "./visuals";
import { StartScreen } from "./start-screen";
import { Explorer, GameIcon, Icon, QuickOpen, SearchPane, entryKey, entryName, namespace, registryKinds, registryLabels, type ExplorerKind } from "./workbench";
import { EditAnywhereContext, EditAnywhereMenu, type EditAnywhereTarget } from "./context-menu";
import { postJson } from "./api";
import { ModCard, ModsSidebar, Progression, ProgressionSidebar, useModAudit, useProgression } from "./pack-views";
import { SetupGate } from "./setup-gate";
import { MenuBar, type Menu } from "./menubar";
import { RunToolbar } from "./run-config";
import { WorkspaceDialog } from "./workspace";
import { PrismDialog } from "./prism-panel";
import { PakkuDialog, pakkuLoaderLabels, usePakku } from "./pakku-panel";
import { errorScript, KubeJsErrors, KubeJsSidebar, type KubeJsFile } from "./kubejs-panel";
import { configPath, ConfigsSidebar, ConfigSpecView } from "./configs-panel";
import { itemRuleLists, ObliteratorSidebar, useObliterator, type OpenObliterator } from "./obliterator";
import { RecipeWizard } from "./recipe-wizard";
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

type Panel = "sync" | "pending" | "overlay" | "git" | "output" | "problems";
interface OpenFileTab {
  key: string;
  path: string;
  content: string;
  root: string;
  rootKind?: KubeJsFile["root"];
  revision: number;
  reloadScope?: ReloadScope;
  jumpLine?: number;
  jumpSeq?: number;
  dirty: boolean;
}

function workspaceFileKey(workspace: string, path: string, rootKind?: KubeJsFile["root"]) {
  return `file:${workspace}:${rootKind ?? "workspace"}:${path}`;
}

const panelSizes = {
  leftWidth: { initial: 270, min: 200, max: 560 },
  rightWidth: { initial: 290, min: 220, max: 520 },
  bottomHeight: { initial: 240, min: 120, max: 520 },
};
type PanelSize = keyof typeof panelSizes;

function clampPanelSize(panel: PanelSize, value: number) {
  const { min, max } = panelSizes[panel];
  return Math.min(max, Math.max(min, value));
}

function usePanelSize(panel: PanelSize) {
  const [size, setSize] = useState(() => {
    try {
      const stored = localStorage.getItem(`lodestone.${panel}`);
      if (stored !== null && Number.isFinite(Number(stored))) return clampPanelSize(panel, Number(stored));
    } catch {
      return panelSizes[panel].initial;
    }
    return panelSizes[panel].initial;
  });
  useEffect(() => {
    try {
      localStorage.setItem(`lodestone.${panel}`, String(size));
    } catch {
      // The panel still works when storage is unavailable.
    }
  }, [panel, size]);
  return [size, setSize] as const;
}
const sidebarLabels = {
  explorer: "Explorer", search: "Search", compare: "Compare Versions", git: "Source Control",
  mods: "Mods", handbook: "Handbook", progression: "Progression", world: "World & Data", kubejs: "KubeJS", configs: "Configs", obliterator: "Item Obliterator",
} as const;
type SidebarView = keyof typeof sidebarLabels;
type DocumentTab = { key: string; label: string } & (
  | { kind: "compare"; comparison: Comparison }
  | { kind: "git"; selection: GitSelection }
  | { kind: "mods"; id: string }
  | { kind: "handbook"; entryId?: string }
  | { kind: "progression" }
  | { kind: "configs"; modId: string }
  | { kind: "world"; selection: WorldSelection }
  | ({ kind: "recipe-wizard" } & RecipeWizardOptions)
);

type RecipeWizardOptions = { initial?: RecipeEntry; outputItem?: string };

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
    case "world_changed":
      return event.payload.worldLoaded ? "World loaded." : "World closed.";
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
  const [openFiles, setOpenFiles] = useState<OpenFileTab[]>([]);
  const [activeFileKey, setActiveFileKey] = useState<string>();
  const currentFiles = useRef<OpenFileTab[]>([]);
  const fileRequest = useRef(0);
  const pendingFiles = useRef(new Map<string, number>());
  const insertingKubeJs = useRef(false);
  const noticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [documentKey, setDocumentKey] = useState<string>();
  const [workspaceRevision, setWorkspaceRevision] = useState(Date.now);
  const [workspaceConfig, setWorkspaceConfig] = useState<WorkspaceConfig>();
  const [packContent, setPackContent] = useState<PackContentSummary>();
  const [packContentError, setPackContentError] = useState("");
  const changes = useSyncChanges(workspaceRevision, revision);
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
  const [inspectorPref, setInspectorPref] = useState<"auto" | "open" | "closed">("auto");
  const [leftWidth, setLeftWidth] = usePanelSize("leftWidth");
  const [rightWidth, setRightWidth] = usePanelSize("rightWidth");
  const [bottomHeight, setBottomHeight] = usePanelSize("bottomHeight");
  const [panel, setPanel] = useState<Panel>("pending");
  const [panelOpen, setPanelOpen] = useState(false);
  const [fileFocusRequest, setFileFocusRequest] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const [modal, setModal] = useState<"bridge" | "version" | "release" | "quick" | "prism" | "pakku">();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [editAnywhereTarget, setEditAnywhereTarget] = useState<EditAnywhereTarget>();
  const [output, setOutput] = useState<{ time: string; message: string; error: boolean }[]>([]);
  const activeId = status?.snapshot.id;
  const snapshot = snapshotData?.metadata.id === activeId ? snapshotData : undefined;
  const catalog = useMemo(() => makeCatalog(snapshot), [snapshot]);
  const workspace = (activeId && tabState[activeId]) || { tabs: [], selected: "" };
  const entry = workspace.tabs.find(({ key }) => key === workspace.selected);
  const block = entry?.kind === "blocks" ? snapshot?.blocks?.find(({ id }) => id === entry.id) : undefined;
  const editor = documents.find(({ key }) => key === documentKey);
  const activeFile = openFiles.find(({ key }) => key === activeFileKey);
  const selected = editor?.key ?? activeFile?.key ?? entry?.key;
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
  const activeEntry = !editor && !activeFile ? entry : undefined;
  const inspector = detail && activeEntry && activeEntry.kind !== "blocks" ? { detail, kind: activeEntry.kind } : undefined;
  const [wide, setWide] = useState(() => window.innerWidth >= 1100);
  useEffect(() => {
    const media = window.matchMedia("(min-width: 1100px)");
    const update = () => setWide(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const inspectorOpen = inspectorPref === "auto" ? wide && !!inspector : inspectorPref === "open";
  const toggleInspector = () => setInspectorPref(inspectorOpen ? "closed" : "open");
  const copyId = editor?.kind === "mods" ? editor.id : activeEntry?.id;
  const hasTabs = !!(workspace.tabs.length || openFiles.length || documents.length);
  const { packPath, instancePath } = workspaceConfig ?? {};
  const fileWorkspace = JSON.stringify([packPath, instancePath]);
  const separateInstance = !!(packPath && instancePath && packPath !== instancePath);
  const handbook = useHandbook(fileWorkspace, revision, separateInstance, setNotice);
  useEffect(() => {
    fileRequest.current++;
    pendingFiles.current.clear();
  }, [workspaceRevision, fileWorkspace]);
  useEffect(() => {
    updateOpenFiles(() => []);
    setActiveFileKey(undefined);
  }, [fileWorkspace]);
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
  const scriptErrors = (file: Pick<OpenFileTab, "path" | "rootKind">) => kubeJs?.errors.filter((error) => {
    const script = errorScript(error, kubeJs.scripts);
    return script && script.root === file?.rootKind && script.relativePath === file.path;
  });
  const kubeJsErrorCount = kubeJs?.errors.length ?? 0;
  function visibleView(view: SidebarView) {
    if (sidebarOpen && sidebarView === view) return true;
    if (view === "handbook") return handbook.summary?.detected || handbook.summary?.modInstalled;
    if (view === "obliterator") return obliterator.summary?.detected || obliterator.summary?.modInstalled;
    if (view === "kubejs") return kubeJs?.detected || snapshot?.mods?.some(mod => mod.id === "kubejs");
    return true;
  }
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
      const key = workspaceFileKey(fileWorkspace, result.relativePath, result.root);
      const hasDraft = currentFiles.current.some((tab) => tab.key === key && tab.dirty);
      const opened = await openFile(result.relativePath, true, result.root, hasDraft ? undefined : result.line);
      const filename = result.relativePath;
      const savedMessage = hasDraft
        ? `KubeJS snippet saved to ${filename} on disk. The open draft has unsaved changes.`
        : `KubeJS snippet saved to ${filename}.`;
      const message = result.reloadError ? `${savedMessage} ${result.reloadError}`
        : result.reloaded ? `${savedMessage} Reload complete.` : savedMessage;
      if (result.reloadError) log(result.reloadError, true);
      setNotice((current) => opened ? message : current || message);
      clearTimeout(noticeTimer.current);
      if (!hasDraft && !result.reloadError) noticeTimer.current = setTimeout(() => setNotice((current) => current === message ? "" : current), 3500);
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      insertingKubeJs.current = false;
    }
  }

  function updateOpenFiles(update: (tabs: OpenFileTab[]) => OpenFileTab[]) {
    const tabs = update(currentFiles.current);
    currentFiles.current = tabs;
    setOpenFiles(tabs);
  }

  async function openFile(path: string, refresh = false, rootKind?: KubeJsFile["root"], jumpLine?: number) {
    const key = workspaceFileKey(fileWorkspace, path, rootKind);
    const current = currentFiles.current.find((tab) => tab.key === key);
    const request = ++fileRequest.current;
    if (current) {
      focusTab(key, request);
      if (jumpLine !== undefined) updateOpenFiles((tabs) => tabs.map((tab) =>
        tab.key === key ? { ...tab, jumpLine, jumpSeq: request } : tab));
      if (!refresh || current.dirty) return true;
    }

    pendingFiles.current.set(key, request);
    setNotice("");
    try {
      const params = new URLSearchParams({ path });
      if (rootKind) params.set("rootKind", rootKind);
      const next = await getJson<Pick<OpenFileTab, "path" | "root" | "rootKind" | "content" | "reloadScope">>(`/api/file?${params}`);
      if (pendingFiles.current.get(key) !== request) return false;
      const latest = currentFiles.current.find((tab) => tab.key === key);
      if (latest?.dirty || (latest && latest.content !== current?.content)) return true;

      const changed = !latest || latest.content !== next.content || latest.root !== next.root;
      const tab: OpenFileTab = {
        ...latest, ...next, key, revision: changed ? request : latest.revision, dirty: false,
        ...(jumpLine === undefined ? {} : { jumpLine, jumpSeq: request }),
      };
      updateOpenFiles((tabs) => latest ? tabs.map((item) => item.key === key ? tab : item) : [...tabs, tab]);
      if (request === fileRequest.current) focusTab(key, request);
      return true;
    } catch (error) {
      if (request === fileRequest.current) setNotice((error as Error).message);
      return false;
    } finally {
      if (pendingFiles.current.get(key) === request) pendingFiles.current.delete(key);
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
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key !== "k" && key !== "b" && key !== "j") return;
      event.preventDefault();
      if (event.repeat) return;
      if (key === "b") setSidebarOpen((open) => !open);
      else if (key === "j") setPanelOpen((open) => !open);
      else setModal((current) => current === "quick" ? undefined : current ?? "quick");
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
    fileRequest.current++;
    setActiveFileKey(undefined);
    setDocumentKey(undefined);
  }

  const select = (kind: ExplorerKind, id: string, registry?: string) => {
    if (activeId) {
      openTab(activeId, makeTab(kind, id, registry));
      if (window.innerWidth <= 620) {
        setSidebarOpen(false);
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
    fileRequest.current++;
    setActiveFileKey(undefined);
    if (window.innerWidth <= 620) setSidebarOpen(false);
  }

  function openRecipeWizard(options: RecipeWizardOptions = {}) {
    const { initial, outputItem } = options;
    const label = initial ? `Edit · ${entryName(initial.result?.item ?? initial.id)}` : "Visual Recipe";
    openDocument({ key: crypto.randomUUID(), kind: "recipe-wizard", label, initial, outputItem });
  }

  function openHandbook(entry?: HandbookEntry, create = false) {
    if ((create || entry || !handbook.draft) && !handbook.select(entry ?? handbook.entries[0], create)) return;
    openDocument({ key: "handbook", kind: "handbook", label: "Handbook", entryId: entry?.id });
  }

  function openProgression() {
    openDocument({ key: "progression", kind: "progression", label: "Progression" });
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

  function focusTab(key: string, request?: number) {
    if (request === undefined) fileRequest.current++;
    const isFile = currentFiles.current.some((tab) => tab.key === key);
    const isDocument = documents.some((tab) => tab.key === key);
    setActiveFileKey(isFile ? key : undefined);
    setDocumentKey(isDocument ? key : undefined);
    if (isFile && window.innerWidth <= 620) setSidebarOpen(false);
    if (!isFile && !isDocument && activeId) {
      updateTabs(activeId, (current) => ({ ...current, selected: key }));
    }
  }

  function closeTab(key: string) {
    const files = currentFiles.current;
    const index = files.findIndex((tab) => tab.key === key);
    if (index >= 0) {
      const tab = files[index];
      if (tab.dirty && !window.confirm(`Discard changes to ${tab.path}?`)) return;
      pendingFiles.current.delete(key);
      updateOpenFiles((tabs) => tabs.filter((item) => item.key !== key));
      if (activeFileKey === key) {
        const previous = files[index - 1] ?? entry ?? workspace.tabs.at(-1) ?? files[index + 1] ?? documents[0];
        if (previous) focusTab(previous.key);
        else {
          fileRequest.current++;
          setActiveFileKey(undefined);
        }
      }
      return;
    }
    if (key === "handbook" && !handbook.select()) return;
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
    if (currentFiles.current.some((tab) => tab.dirty) && !window.confirm("Discard changes to all open files?")) return;
    if (!handbook.select()) return;
    fileRequest.current++;
    pendingFiles.current.clear();
    updateOpenFiles(() => []);
    setActiveFileKey(undefined);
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
  }

  function showPending() {
    showPanel("pending");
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

  const [retry, setRetry] = useState<"boot" | "restart" | null>(null);
  useEffect(() => setRetry(null), [workspaceRevision]);
  async function bridgeAction(action: "boot" | "restart" | "refresh", force = false) {
    setRetry(null);
    setBusy(true);
    setNotice("");
    try {
      if (action === "refresh") {
        setStatus(await postJson<InspectorStatus>("/api/bridge/refresh", {}));
        setRevision((value) => value + 1);
      } else {
        showOutput();
        const response = await fetch(`/api/bridge/${action}`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force }),
        });
        const { message, error, canForce } = await response.json();
        setRevision(v => v + 1);
        if (response.status === 409 && canForce) setRetry(action);
        if (!response.ok) throw new Error(error);
        setNotice(message);
      }
    } catch (error) {
      const message = (error as Error).message;
      setNotice(message);
      log(message, true);
      showOutput();
    } finally {
      setBusy(false);
    }
  }

  async function runBridgeCommand(command: string) {
    log(`> ${command}`);
    try {
      const result = await postJson<BridgeCommandResult>("/api/bridge/command", { command });
      for (const line of result.output) log(line, !result.ok);
      if (!result.output.length) log(result.ok ? "Command complete." : "Command failed.", !result.ok);
    } catch (error) {
      log((error as Error).message, true);
    }
  }

  function openEditAnywhere(event: ReactMouseEvent, target: { itemId: string } | { recipe: RecipeEntry }) {
    event.preventDefault();
    event.stopPropagation();
    setEditAnywhereTarget({ ...target, x: event.clientX, y: event.clientY });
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
    showPanel("output");
  }

  const connection = statusError || (live ? "Live Bridge" : status ? "Offline Cache" : "Connecting");
  function showPanel(next: Panel) {
    setPanel(next);
    setPanelOpen(true);
  }

  function switchPack() {
    if ((handbook.dirty || currentFiles.current.some(tab => tab.dirty)) &&
        !window.confirm("Switching packs will discard unsaved changes. Continue?")) return;
    window.dispatchEvent(new Event("switch-pack"));
  }

  const commands = [
    ...(!busy && activeId ? [{ name: "New Version...", run: () => setModal("version") }] : []),
    { name: "New Visual Recipe (KubeJS)...", run: () => openRecipeWizard() },
    ...(Object.keys(sidebarLabels) as SidebarView[]).map((view) => ({
      name: `Show ${sidebarLabels[view]}`, run: () => showSidebar(view),
    })),
    { name: "Show Pending Changes", run: showPending },
    { name: "Show Static Overlays", run: () => showPanel("overlay") },
    { name: "Show Bridge Output", run: showOutput },
    { name: "Show Git Log", run: () => showPanel("git") },
    { name: "Show Problems", run: () => showPanel("problems") },
    { name: "Toggle Inspector", run: toggleInspector },
    ...(entry && !activeFile && !editor ? editorModes.map((mode) => ({ name: `Show ${mode} Editor`, run: () => setMode(mode) })) : []),
  ];

  const menus: Menu[] = [
    { label: "File", items: [
      { label: "New Visual Recipe (KubeJS)...", run: () => openRecipeWizard() },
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
      { label: "Toggle Left Sidebar", shortcut: "Ctrl+B", run: () => setSidebarOpen((value) => !value) },
      { label: "Toggle Right Inspector", run: toggleInspector },
      { label: "Toggle Bottom Panel", shortcut: "Ctrl+J", run: () => setPanelOpen((value) => !value) },
    ] },
    { label: "Workspace", items: [
      { label: "Switch Pack...", run: switchPack },
      { label: "Workspace Settings...", run: () => setModal("bridge") },
      { label: "Prism Launcher...", run: openPrism },
      { label: "Pakku...", run: openPakku },
      { label: "Git Source Control", run: () => showSidebar("git") },
      { label: "Handbook", run: () => { showSidebar("handbook"); openHandbook(); } },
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

  const reloadScopes = new Set(pending.map(({ scope }) => scope)).size;
  const stackCount = (count: number) => count > 99 ? "99+" : count;
  const applying = busy || status?.applying;
  return <EditAnywhereContext.Provider value={{
    openItemMenu: (event, itemId) => openEditAnywhere(event, { itemId }),
    openRecipeMenu: (event, recipe) => openEditAnywhere(event, { recipe }),
  }}><AssetRevision.Provider value={`${workspaceRevision}-${live}`}><div className="workbench" style={{
    "--left-sidebar-width": `${leftWidth}px`,
    "--right-sidebar-width": `${rightWidth}px`,
    "--bottom-panel-height": `${bottomHeight}px`,
  } as CSSProperties}>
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
        <RunToolbar showOutput={showOutput} log={log} />
        <div className="title-live-status">{applying ? <span className="live-status-pill applying" role="status"><span />Applying…</span>
          : live && status?.restartRequired ? <div className="live-status-actions">
            <span className="live-status-pill restart" role="status"><span />Restart Needed</span>
            <button type="button" onClick={() => void bridgeAction("restart")}>Restart Game</button>
          </div> : live ? <button type="button" className="live-status-pill live" title="Refresh live snapshot"
            onClick={() => void bridgeAction("refresh")}><span />Live · In Sync</button>
          : <div className="live-status-actions">
            <span className="live-status-pill" title={connection} role="status"><span />Offline</span>
            {instancePath && <button title="Sync the pack, update the bridge and start the game" className="primary-button" disabled={busy} type="button"
              onClick={() => void bridgeAction(retry ?? "boot", !!retry)}>{retry ? "Launch Anyway" : "Play"}</button>}
          </div>}</div>
        <button className="icon-button" aria-label="Toggle Inspector" aria-pressed={inspectorOpen}
          title="Toggle Inspector" onClick={toggleInspector}><Icon name="inspector" /></button>
        <button className="icon-button" aria-label="Toggle Bottom Panel" aria-pressed={panelOpen}
          title="Toggle Bottom Panel" onClick={() => setPanelOpen(!panelOpen)}><Icon name="panel" /></button>
      </div>
    </header>
    <div className="workspace">
      <nav className="activity-bar" aria-label="Workbench views">
        {(Object.keys(sidebarLabels) as SidebarView[]).filter(visibleView).map((view) => <button key={view}
          aria-label={view === "git" ? `Source Control, ${gitCount} changed files` : view === "mods" && modAlertCount > 0
            ? `Mods, ${modUpdateCount} updates, ${orphanCount} orphan libraries` : view === "kubejs" && kubeJsErrorCount > 0
            ? `KubeJS, ${kubeJsErrorCount} script errors` : view === "obliterator" && obliteratorCount > 0
            ? `Item Obliterator, ${obliteratorCount} rules` : sidebarLabels[view]}
          title={sidebarLabels[view]} aria-pressed={sidebarOpen && sidebarView === view}
          onClick={() => {
            showSidebar(view, true);
            if (view === "handbook" && editor?.kind !== "handbook" && window.innerWidth > 620) openHandbook();
            if (view === "progression" && editor?.kind !== "progression" && window.innerWidth > 620) openProgression();
          }}><GameIcon name={view} />
          {view === "git" && gitCount > 0 && <span className="activity-count">{stackCount(gitCount)}</span>}
          {view === "mods" && modAlertCount > 0 && <span className="activity-count">{stackCount(modAlertCount)}</span>}
          {view === "obliterator" && obliteratorCount > 0 && <span className="activity-count">{stackCount(obliteratorCount)}</span>}
          {view === "kubejs" && kubeJsErrorCount > 0 && <span className="activity-count kubejs-count">{stackCount(kubeJsErrorCount)}</span>}
        </button>)}
        <button aria-label={`Pending Changes (${pending.length})`} title="Pending Changes"
          aria-pressed={panelOpen && panel === "pending"} onClick={showPending}><GameIcon name="pending" />
          {!!pending.length && <span className="activity-count">{stackCount(pending.length)}</span>}</button>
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
          <ModsSidebar key={packPath} {...mods} pakku={pakku} activeId={editor?.kind === "mods" && !activeFile ? editor.id : undefined} open={openMod} />
        </div>}
        {sidebarView === "handbook" && <HandbookSidebar book={handbook} open={openHandbook} />}
        {visitedViews.includes("progression") && <div className="sidebar-view" hidden={sidebarView !== "progression"}>
          <ProgressionSidebar state={progression} catalog={catalog} open={openProgression} />
        </div>}
        {visitedViews.includes("kubejs") && <div className="sidebar-view" hidden={sidebarView !== "kubejs"}>
          <KubeJsSidebar key={workspaceRevision} summary={kubeJs} error={kubeJsError} canCreate={!!(packPath || instancePath)}
            active={activeFile?.rootKind ? { relativePath: activeFile.path, root: activeFile.rootKind } : undefined}
            open={openKubeJsFile} onVisualRecipe={() => openRecipeWizard()} onCreate={(created) => {
              setKubeJsRevision((value) => value + 1);
              openKubeJsFile(created);
            }} />
        </div>}
        {visitedViews.includes("configs") && <div className="sidebar-view" hidden={sidebarView !== "configs"}>
          <ConfigsSidebar key={workspaceRevision} files={configFiles} snapshot={snapshot} error={configsError}
            active={activeFile ? configFiles.find((config) => config.relativePath === activeFile.path && config.rootKind === activeFile.rootKind) : undefined}
            openFile={openConfigFile} openMod={(modId, label) =>
              openDocument({ key: JSON.stringify(["configs", modId]), kind: "configs", modId, label })} />
        </div>}
        {visitedViews.includes("obliterator") && <div className="sidebar-view" hidden={sidebarView !== "obliterator"}>
          <ObliteratorSidebar key={workspaceRevision} state={obliterator} catalog={catalog} select={select}
            open={openObliterator} canCreate={!!(packPath || instancePath)}
            canSync={separateInstance} />
        </div>}
        {visitedViews.includes("world") && <div className="sidebar-view" hidden={sidebarView !== "world"}>
          <WorldSidebar snapshot={snapshot} packs={packContent?.packs} packError={packContentError} error={snapshotError || statusError} open={(selection) =>
            openDocument({ key: JSON.stringify(["world", selection.view, selection.kind, selection.id]),
              kind: "world", selection, label: selection.label })} />
        </div>}
      </aside>
      {sidebarOpen && <PanelSplitter panel="leftWidth" size={leftWidth} resize={setLeftWidth} label="Resize Left Sidebar" />}
      <main className="editor-stack" aria-label="Editor workbench">
        {hasTabs && <div className="editor-tabs" aria-label="Open editors">
          {workspace.tabs.map((tab) => <EditorTab key={tab.key} id={tab.key} icon={tab.kind}
            label={entryName(tab.id)} title={tab.registry ? `${tab.id} · ${tab.registry}` : tab.id}
            active={tab.key === selected} focus={focusTab} close={closeTab} />)}
          {openFiles.map((tab) => <EditorTab key={tab.key} id={tab.key} icon="explorer"
            label={`${tab.path.split("/").at(-1)}${tab.dirty ? " •" : ""}`}
            title={tab.path} active={tab.key === selected} focus={focusTab} close={closeTab} />)}
          {documents.map((tab) => <EditorTab key={tab.key} id={tab.key} icon={tab.kind === "recipe-wizard" ? "recipes" : tab.kind} label={tab.label}
            title={tab.kind === "git" ? tab.selection.path : tab.label} active={tab.key === selected} focus={focusTab} close={closeTab} />)}
        </div>}
        <div className="editor-document" hidden={!!editor || !!activeFile}>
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
                visible={!editor && !activeFile} /> : <p className="pane-message">
                  {snapshot ? "Block not found in this snapshot." : snapshotError || "Loading block…"}
                </p>
              : detail ? <div className={`editor-content mode-${entry.mode.toLowerCase()}`}>
              {entry.mode !== "JSON" && <VisualEditor obliterator={obliterator} detail={detail} kind={entry.kind} catalog={catalog} select={select}
                openRecipeWizard={openRecipeWizard} onKubeJsAction={packPath || instancePath ? onKubeJsAction : undefined} />}
              {entry.mode !== "Visual" && <JsonPane key={entry.key} entry={detail.entry} />}
            </div> : <p className="pane-message" role={detailError ? "alert" : "status"}>{detailError ?? "Loading entry…"}</p>}
          </>}
          {!entry && !editor && !activeFile && (statusError || snapshotError || !snapshot
            ? <div className="empty-editor"><Icon name="brand" /><p>{statusError || snapshotError || "Loading snapshot…"}</p></div>
            : <StartScreen name={pakku.summary?.name || packPath?.split(/[\\/]/).filter(Boolean).at(-1) || "Sample data"}
              version={pakku.summary?.version || version} search={() => setModal("quick")}
              newRecipe={packPath || instancePath ? () => openRecipeWizard() : undefined}
              browseMods={() => showSidebar("mods")} switchPack={switchPack} settings={() => setModal("bridge")} />)}
        </div>
        {openFiles.map(({ key, ...file }) => <div key={key} className="file-document" hidden={key !== activeFileKey}>
          <WorkspaceFile separateInstance={separateInstance} instanceOnly={!packPath} key={file.revision} {...file} canReload={live && (file.reloadScope === "SERVER_DATA" || file.reloadScope === "CLIENT_ASSETS")}
            specs={snapshot?.configSpecs?.filter(spec => configPath(spec.file) === configPath(file.path))}
            scriptErrors={scriptErrors(file)} onDirty={(dirty) => {
              if (currentFiles.current.some((tab) => tab.key === key && tab.revision === file.revision && tab.dirty !== dirty)) {
                updateOpenFiles((tabs) => tabs.map((tab) => tab.key === key ? { ...tab, dirty } : tab));
              }
            }} onSaved={(content) => {
              updateOpenFiles((tabs) => tabs.map((tab) => tab.key === key && tab.revision === file.revision ? { ...tab, content } : tab));
              if (!file.rootKind) return;
              setKubeJsRevision((value) => value + 1);
              if (file.path.split("/").at(-1) === "item_obliterator.json5") obliterator.refresh();
            }} />
        </div>)}
        {documents.map((tab) => tab.kind === "recipe-wizard" && <div key={tab.key} className="file-document" hidden={tab.key !== editor?.key}>
          <RecipeWizard separateInstance={separateInstance} catalog={catalog} snapshot={snapshot} kubeJs={kubeJs}
            initial={tab.initial} outputItem={tab.outputItem} openScript={openKubeJsFile}
            onSaved={() => setKubeJsRevision((value) => value + 1)} />
        </div>)}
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
        {editor?.kind === "handbook" && <HandbookBookEditor book={handbook} open={openHandbook} snapshot={snapshot} />}
        {editor?.kind === "progression" && <Progression canEdit={!!(packPath || instancePath)} hideObliterated={hideObliterated} toggleObliterated={toggleObliterated} obliterator={obliterator} state={progression} catalog={catalog} select={select} />}
        {editor?.kind === "compare" && <div className="compare-document">
          <Compare key={editor.key} {...editor.comparison} revision={revision}
            onEditRecipe={(initial) => openRecipeWizard({ initial })}
            onKubeJsAction={packPath || instancePath ? onKubeJsAction : undefined}
            onSelect={(id, kind, entryId, registry) => void switchSnapshot(id, makeTab(kind, entryId, registry))} />
        </div>}
      </main>
      {inspectorOpen && <>
        <PanelSplitter panel="rightWidth" size={rightWidth} resize={setRightWidth} label="Resize Inspector" />
        <aside className="right-sidebar" aria-label="References and metadata">
          <div className="sidebar-heading">References &amp; Metadata</div>
          <div className="sidebar-scroll">
            {inspector
              ? <Inspector obliterator={obliterator} openObliterator={openObliterator} {...inspector} catalog={catalog} select={select}
                openKubeJsFile={openKubeJsFile} kubeJsRevision={`${workspaceRevision}:${kubeJsRevision}`}
                openRecipeWizard={openRecipeWizard} onKubeJsAction={packPath || instancePath ? onKubeJsAction : undefined} />
              : <p className="pane-message">{editor?.kind === "compare" ? "Open a changed entry to view its references." : "Select an entry to view its references."}</p>}
          </div>
        </aside>
      </>}
    </div>
    {panelOpen && <>
      <PanelSplitter panel="bottomHeight" size={bottomHeight} resize={setBottomHeight} label="Resize Bottom Panel" />
      <section className="bottom-panel" aria-label="Bottom Panel">
        <div className="panel-tabs">
          <button aria-pressed={panel === "pending"} onClick={() => setPanel("pending")}>Pending Changes {pending.length > 0 && <span>{(pending.length).toLocaleString("en-US")}</span>}</button>
          <button aria-pressed={panel === "sync"} onClick={() => setPanel("sync")}>Instance Changes {changes.rows.length > 0 && <span>{(changes.rows.length).toLocaleString("en-US")}</span>}</button>
          <button aria-pressed={panel === "overlay"} onClick={() => setPanel("overlay")}>Overlay</button>
          <button aria-pressed={panel === "git"} onClick={() => setPanel("git")}>Git</button>
          <button aria-pressed={panel === "output"} onClick={() => setPanel("output")}>Bridge Output</button>
          <button aria-pressed={panel === "problems"} onClick={() => setPanel("problems")}>Problems {bridgeProblems.length + kubeJsErrorCount > 0 && <span>{(bridgeProblems.length + kubeJsErrorCount).toLocaleString("en-US")}</span>}</button>
          <button className="icon-button panel-close" aria-label="Close Bottom Panel" title="Close Bottom Panel"
            onClick={() => setPanelOpen(false)}><Icon name="close" /></button>
        </div>
        <div className={panel === "git" ? "panel-body git-panel-body" : "panel-body"}>
          {panel === "pending" && <PendingChanges fileInput={fileInput} status={status} busy={busy} reload={reload} openFile={async (path) => { await openFile(path); }} />}
          {panel === "sync" && <SyncPanel {...changes} refresh={() => setRevision(v => v + 1)} />}
          {panel === "overlay" && <Overlay revision={revision} live={live} />}
          {panel === "git" && <GitLogPanel key={workspaceRevision} git={git} openDiff={openGitDiff} />}
          {panel === "output" && <BridgeOutput output={output} empty="Waiting for Bridge events." runCommand={live ? runBridgeCommand : undefined} />}
          {panel === "problems" && <>
            {!!kubeJs?.errors.length && <KubeJsErrors errors={kubeJs.errors} scripts={kubeJs.scripts} open={openKubeJsFile} />}
            {(bridgeProblems.length > 0 || !kubeJsErrorCount) && <BridgeOutput output={bridgeProblems} empty="No problems reported." />}
          </>}
        </div>
      </section>
    </>}
    <footer className="status-bar">
      <span className="connection" title={`Protocol v${status?.snapshot.protocolVersion ?? PROTOCOL_VERSION}`}><span className={`status-dot ${live ? "live" : ""}`} />{connection}</span>
      {status && <><span>{version}</span><span>MC {status.snapshot.minecraftVersion}
        {status.snapshot.loader && ` · ${pakkuLoaderLabels[status.snapshot.loader]}`}</span></>}
      <GitBranchWidget key={workspaceRevision} git={git} showOutput={showOutput}
        openLog={() => showPanel("git")}
        openRelease={busy || !activeId ? undefined : () => setModal("release")} />
      {status?.sample && <span>Sample</span>}
      <span className="status-fill" />
      {snapshot && <span className="registry-summary">{[...registryKinds, "blocks" as const].map((kind) =>
        `${(snapshot[kind]?.length ?? 0).toLocaleString("en-US")} ${kind === "blocks" ? "Blocks" : registryLabels[kind]}`).join(" · ")}</span>}
      {reloadScopes > 0 && <span>{reloadScopes.toLocaleString("en-US")} reload {reloadScopes === 1 ? "scope" : "scopes"}</span>}
    </footer>
    {notice && <div className="notice" role="status">{notice}<button className="icon-button" aria-label="Dismiss message"
      onClick={() => setNotice("")}><Icon name="close" /></button></div>}
    {modal === "quick" && <QuickOpen {...obliteratorFilter} close={() => setModal((current) => current === "quick" ? undefined : current)} commands={commands}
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
    {editAnywhereTarget && <EditAnywhereMenu target={editAnywhereTarget} close={() => setEditAnywhereTarget(undefined)}
      catalog={catalog} snapshot={snapshot} obliterator={obliterator} writable={!!(packPath || instancePath)}
      inspectItem={(id) => { select("items", id); setInspectorPref("open"); }}
      newRecipe={(id) => openRecipeWizard({ outputItem: id })}
      addTooltip={(id, tooltip) => onKubeJsAction({ action: "add_tooltip", id, tooltip })}
      viewProgression={(id) => {
        progression.setFocus(id);
        progression.setMode("Crafting Tree");
        progression.setDirection("requirements");
        openProgression();
      }}
      editRecipe={(recipe) => openRecipeWizard({ initial: recipe })}
      removeRecipe={(id) => onKubeJsAction({ action: "remove_recipe", id })}
      inspectRecipe={(id) => { select("recipes", id); setInspectorPref("open"); }}
      report={setNotice} />}
  </div></AssetRevision.Provider></EditAnywhereContext.Provider>;
}

function PanelSplitter({ panel, size, resize, label }: {
  panel: PanelSize; size: number; resize: (size: number) => void; label: string;
}) {
  const horizontal = panel === "bottomHeight";
  const direction = panel === "leftWidth" ? 1 : -1;
  const { initial, min, max } = panelSizes[panel];
  const [dragging, setDragging] = useState(false);
  const cleanup = useRef<() => void>(undefined);

  useEffect(() => () => cleanup.current?.(), []);

  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    cleanup.current?.();
    const pointerId = event.pointerId;
    event.currentTarget.setPointerCapture(pointerId);
    const start = horizontal ? event.clientY : event.clientX;
    const dragClass = horizontal ? "dragging-splitter-h" : "dragging-splitter-v";
    document.body.classList.add(dragClass);
    setDragging(true);

    function move(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return;
      const position = horizontal ? pointer.clientY : pointer.clientX;
      resize(clampPanelSize(panel, size + direction * (position - start)));
    }

    function finish(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return;
      cleanup.current?.();
      setDragging(false);
    }

    cleanup.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      document.body.classList.remove(dragClass);
      cleanup.current = undefined;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  }

  return <div className={`splitter-${horizontal ? "h" : "v"}${dragging ? " dragging" : ""}`}
    role="separator" aria-label={label} aria-orientation={horizontal ? "horizontal" : "vertical"}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={size} tabIndex={0}
    onPointerDown={startDrag} onDoubleClick={() => resize(initial)}
    onKeyDown={(event) => {
      const decrease = horizontal ? "ArrowUp" : "ArrowLeft";
      const increase = horizontal ? "ArrowDown" : "ArrowRight";
      if (event.key !== decrease && event.key !== increase) return;
      event.preventDefault();
      resize(clampPanelSize(panel, size + direction * (event.key === decrease ? -10 : 10)));
    }} />;
}

function EditorTab({ id, icon, label, title, active, focus, close }: {
  id: string; icon: ExplorerKind | SidebarView | "folder"; label: string; title: string; active: boolean;
  focus: (id: string) => void; close: (id: string) => void;
}) {
  const tab = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) tab.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  return <div ref={tab} className={`editor-tab ${active ? "active" : ""}`}
    onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
    onAuxClick={(event) => {
      if (event.button !== 1) return;
      event.preventDefault();
      close(id);
    }}>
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
      <input ref={fileInput} aria-label="Workspace file path" placeholder="Open a file by path, for example config/fml.toml" value={path} onChange={(event) => setPath(event.target.value)} />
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

function BridgeOutput({ output, empty, runCommand }: {
  output: { time: string; message: string; error: boolean }[]; empty: string;
  runCommand?: (command: string) => Promise<void>;
}) {
  const console = useRef<HTMLDivElement>(null);
  const [command, setCommand] = useState("");
  const [running, setRunning] = useState(false);
  const follow = useRef(true);
  useEffect(() => {
    const element = console.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [output]);
  return <><div className="console" ref={console} onScroll={(event) => {
    const element = event.currentTarget;
    follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
  }}>
    {output.map(({ time, message, error }, index) => <div className={error ? "error-log" : ""} key={index}><time>{time}</time> {message}</div>)}
    {!output.length && <p>{empty}</p>}
  </div>
    {runCommand && <form className="bridge-command-bar" onSubmit={(event) => {
      event.preventDefault();
      const value = command.trim();
      if (!value || running) return;
      follow.current = true;
      setRunning(true);
      setCommand("");
      void runCommand(value).finally(() => setRunning(false));
    }}>
      <input aria-label="In-game command" value={command} onChange={(event) => setCommand(event.target.value)}
        placeholder="Run in-game command (e.g. kubejs errors, reload)..." maxLength={2000} />
      <button type="submit" disabled={running || !command.trim()}>{running ? "Running…" : "Run"}</button>
    </form>}
  </>;
}

createRoot(document.getElementById("root")!).render(<SetupGate><App /></SetupGate>);
