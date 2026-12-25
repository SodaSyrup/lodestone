import { checkPort, openBrowser, webDir as dist } from "./runtime-paths";
import { setup, findClientJar, downloadClient } from "./setup";
import { overrideApplied, syncOverrides, syncPakkuToInstance, syncStatus, resolveSync, syncDiff } from "./instance-sync";
import { handbookSummary, saveHandbookTrigger, renameHandbookGroup, saveHandbookEntry, deleteHandbookEntry, saveHandbookConfig } from "./handbook";
import { scanPackContent } from "./pack-content";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { BRIDGE_CONNECTION_FILE, PROGRESSION_EXCLUDED_ITEMS, type CreateVersionResult, type InspectorEvent, type InspectorStatus,
  type PakkuSyncResult, type ReleaseVersionRequest, type ReleaseVersionResult, type ReloadRequest, type RunConfig,
  type RunConfigExecutionResult, type WorkspaceConfig, type WorkspaceConfigFile } from "@lodestone/protocol";
import { sampleChanges, sampleMods, sampleSnapshots } from "./sample";
import { browsePath } from "./browse";
import { BridgeClient } from "./bridge-client";
import { versionDiff } from "./diff";
import { isRegistryKind, isSampleSnapshot, RegistryStore } from "./store";

import { dataDir, object, prepareWorkspaceData, readJson, string, workspaceDataPath, writeJson } from "./local-json";
import { findBridgeJar, createPrismInstance, findPrismInstance, installBridgeToInstance, listPrismInstances, minecraftPath, PrismNotFound, updatePrismInstance, validGroup } from "./prism";
import { pakkuSummary, preparePakkuVersion, updatePakkuMetadata, updatePakkuProjectSide } from "./pakku";
import { cachedPlatformUpdates, checkPlatformUpdates, getModrinthIcons, getModrinthProject, searchModrinth } from "./platforms";
import { loadEquipmentStages, loadMilestones, loadNotes, saveEquipmentStage, saveMilestone, saveNote } from "./pack-meta";
import { modAudit } from "./audit";
import { equipmentProgression, progression } from "./progression";
import { overrideFolders, fileReloadScope, instanceRelativePath, mirrorPackFileToInstance, isIgnored, isWorkspaceDirectory, readWorkspaceFile, separatePack, workspaceRoot, writeWorkspaceFile } from "./files";
import { createKubeJsScript, findKubeJsReferences, insertKubeJsSnippet, kubeJsScriptFile, kubeJsSummary, writeKubeJsRecipeStatements } from "./kubejs";
import { obliteratorFileWorkspace, obliteratorSummary, saveObliteratorConfig, syncObliteratorToInstance, toggleObliteratorEntry } from "./obliterator";
import { classifyReloadScope } from "./reload-scope";
import { WorkspaceWatcher } from "./watcher";
import { analyzeOverlay, reconcileOverlay } from "./overlay";
import { checkoutGitBranch, GitBranchExists, GitReleaseConflict, gitAction, gitCommitDetail, gitDiff, gitStatus, queueGitOperation, releaseGitVersion, validateBranchName } from "./git";
import { launchPrism, runPakku, start, validatePrismWorld } from "./cli";
import { assetSetupStatus, resolveBlockModel, resolveIcon, resolveMinecraftFont, resolveTexture, validateMinecraftJar } from "./assets";
import { scanWorkspaceSnapshot } from "./static-scan";
import { loadRunConfigs, saveRunConfigs } from "./run-configs";

const workspaceFile = resolve(dataDir, "workspace.json");

const port = Number(Bun.env.LODESTONE_PORT ?? 4001);
await checkPort(port);

function parseWorkspace(value: unknown): WorkspaceConfig {
  const saved = object(value);
  return {
    minecraftJarPath: string(saved.minecraftJarPath) ?? null,
    packPath: string(saved.packPath) ?? null,
    instancePath: string(saved.instancePath) ?? null,
    prismRoot: string(saved.prismRoot) ?? null,
    prismExecutable: string(saved.prismExecutable) ?? null,
    prismDefaultWorld: string(saved.prismDefaultWorld) ?? null,
    autoConnectBridge: saved.autoConnectBridge !== false,
    prismTestGroup: validGroup(saved.prismTestGroup) ? string(saved.prismTestGroup) ?? null : null,
  };
}

function loadWorkspaceSettings(selection: WorkspaceConfig, changes: Partial<WorkspaceConfig> = {}) {
  const root = workspaceRoot(selection);
  if (!root) return selection;
  const saved = readJson(workspaceDataPath(root, "workspace.json"));
  if (saved === undefined) return selection;

  const settings = { ...parseWorkspace(saved), ...changes };
  if (workspaceRoot(settings) !== root) {
    settings.packPath = selection.packPath;
    settings.instancePath = selection.instancePath;
  }
  if (!Object.hasOwn(changes, "minecraftJarPath")) {
    settings.minecraftJarPath ??= selection.minecraftJarPath;
  }
  return settings;
}

function persistWorkspace(config: WorkspaceConfig) {
  const root = workspaceRoot(config);
  if (root) writeJson(workspaceDataPath(root, "workspace.json"), config);
  writeJson(workspaceFile, root ? { packPath: config.packPath, instancePath: config.instancePath } : config);
}

const saved = readJson(workspaceFile);
const selection = parseWorkspace(saved);
const instancePath = string(Bun.env.LODESTONE_INSTANCE_PATH);
if (instancePath) selection.instancePath = instancePath;
let workspace = loadWorkspaceSettings(selection, instancePath ? { instancePath } : {});
if (workspaceRoot(workspace) && !existsSync(workspaceRoot(workspace)!)) {
  console.warn(`The last project folder is missing: ${workspaceRoot(workspace)}`);
  workspace = { ...workspace, packPath: null, instancePath: null };
}
const initialRoot = workspaceRoot(workspace);
if (initialRoot && (saved === undefined || readJson(workspaceDataPath(initialRoot, "workspace.json")) === undefined)) {
  persistWorkspace(workspace);
}

const packConfigFolders = [
  ...overrideFolders.map(([folder, side]) => [`${folder}/config`, side] as const),
  ["config", "common"],
] as const;

function editableConfigPath(path: string) {
  return /\.(toml|json|json5|yml|yaml|properties|ini|cfg|txt)$/i.test(path) &&
    !/(^|\/)openloader\/packs\//i.test(path) && !isIgnored(path);
}

function configFileWorkspace(workspace: WorkspaceConfig, path: unknown, rootKind: unknown) {
  if (typeof path !== "string" || !editableConfigPath(path)) return;
  if (rootKind === "pack" && workspace.packPath &&
      packConfigFolders.some(([folder]) => path.startsWith(`${folder}/`))) return workspace;
  if (rootKind === "instance" && workspace.instancePath && path.startsWith("config/")) {
    return { ...workspace, packPath: null };
  }
}

function workspaceConfigFiles(workspace: WorkspaceConfig) {
  const files: WorkspaceConfigFile[] = [];
  function scan(root: string, base: string, side: WorkspaceConfigFile["side"], depth = Infinity, limit = Infinity) {
    if (!isWorkspaceDirectory(root, base)) return;
    function walk(folder: string, remaining: number) {
      const entries = readdirSync(join(root, folder), { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (files.length >= limit) break;
        const relativePath = `${folder}/${entry.name}`;
        if (isIgnored(relativePath) || /(^|\/)openloader\/packs(\/|$)/i.test(relativePath)) continue;
        if (entry.isDirectory() && remaining > 1) walk(relativePath, remaining - 1);
        if (!entry.isFile() || !editableConfigPath(relativePath)) continue;
        const stats = lstatSync(join(root, relativePath), { throwIfNoEntry: false });
        if (!stats?.isFile() || stats.size > 2 * 1024 * 1024) continue;
        files.push({ relativePath, name: entry.name, folder: folder.slice(base.length + 1), side,
          rootKind: side === "instance" ? "instance" : "pack", sizeBytes: stats.size });
      }
    }
    walk(base, depth);
  }
  if (workspace.packPath) {
    for (const [folder, side] of packConfigFolders) scan(workspace.packPath, folder, side);
  }
  if (!files.length && workspace.instancePath) scan(workspace.instancePath, "config", "instance", 2, 300);
  return files;
}

function activeSnapshot() {
  const snapshot = store.snapshot()!;
  if (snapshot.metadata.id === "sample-1" && !snapshot.mods) return { ...snapshot, mods: sampleMods };
  return snapshot;
}

// Each project keeps its snapshots in its own folder. The shared folder only holds sample data.
function openStore(root: string | null) {
  if (root) {
    if (!existsSync(root)) throw new Error(`The folder does not exist: ${root}`);
    prepareWorkspaceData(root);
  }
  const path = Bun.env.LODESTONE_DB ?? (root ? workspaceDataPath(root, "registry.sqlite") : resolve(dataDir, "registry.sqlite"));
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  return new RegistryStore(path, sampleSnapshots);
}
let store = openStore(initialRoot);
const sampleId = sampleSnapshots.at(-1)!.metadata.id;
function scanWorkspace(config: WorkspaceConfig) {
  store.save(scanWorkspaceSnapshot(config), true);
}
if (workspaceRoot(workspace) && isSampleSnapshot(store.activeId)) scanWorkspace(workspace);
else if (!workspaceRoot(workspace) && store.activeId.startsWith("workspace-")) store.activate(sampleId);

let bridge: BridgeClient | undefined;
let connecting = false;
let restartRequired = false;
let restartRevision = 0;
let gameAction = false;
let applying = 0;
let autoApplyQueue = Promise.resolve();
let pollingBridge = false;
let capturedWorld: number | undefined;
let waitingForWorld = false;
let refresh = Promise.resolve();
let workspaceGeneration = 0;
const watcher = new WorkspaceWatcher(
  () => publish(),
  (message) => publish({ type: "log_error", payload: { message } }),
);
let reconciliationIssues: string[] = [];

function overlay() {
  return analyzeOverlay(workspace, { ...store.header()!, items: store.list("items") });
}

function cliOutput(message: string, stream: "stdout" | "stderr") {
  publish({ type: "cli_output", payload: { message, stream } });
}

async function reloadBridge(client: BridgeClient, scope: ReloadRequest["scope"], syncedOverrides = false, savedPath?: string) {
  const scriptReload = scope === "KUBEJS_SERVER" || scope === "KUBEJS_CLIENT";
  const pendingScope = scope === "KUBEJS_SERVER" ? "SERVER_DATA" : scope === "KUBEJS_CLIENT" ? "CLIENT_ASSETS" : scope;
  const changes = watcher.capture(pendingScope);
  const generation = workspaceGeneration;
  const result = await client.reload(scope);
  if (result.status >= 200 && result.status < 300) {
    const payload = JSON.parse(result.body || "{}");
    if (payload.success === true && workspaceGeneration === generation && bridge === client) {
      if (scriptReload) watcher.markApplied(new Map([...changes].filter(([path, value]) => path === savedPath && value !== undefined)));
      else if (!separatePack(workspace)) watcher.markApplied(changes);
      else if (syncedOverrides) watcher.markApplied(new Map(
        [...changes].filter(([path, value]) => overrideApplied(workspace, path, value === undefined)),
      ));
      publish();
    }
  }
  return result;
}

function status(): InspectorStatus {
  const snapshot = store.header()!.metadata;
  const sample = isSampleSnapshot(snapshot.id);
  return { connection: bridge?.live ? "live" : "offline", sample, snapshot, restartRequired, applying: applying > 0 || gameAction, pendingChanges: workspaceRoot(workspace) ? watcher.changes : sampleChanges };
}

function publish(event: InspectorEvent = { type: "status", payload: status() }) {
  server.publish("inspector", JSON.stringify(event));
}

function refreshLiveSnapshot(client: BridgeClient) {
  const operation = refresh.then(async () => {
    if (bridge !== client || !client.live) return;
    const snapshot = await client.snapshot();
    if (bridge !== client || !client.live) return;
    store.save(snapshot);
    publish();
  });
  refresh = operation.catch(() => publish({
    type: "log_error", payload: { message: "Could not refresh the live snapshot." },
  }));
  return operation;
}

function requireRestart() {
  restartRequired = true;
  restartRevision++;
  publish();
}

function kubeJsReloadScope(path: string) {
  const relativePath = instanceRelativePath(path);
  if (!/\.[jt]s$/i.test(relativePath)) return;
  if (relativePath.startsWith("kubejs/server_scripts/")) return "KUBEJS_SERVER";
  if (relativePath.startsWith("kubejs/client_scripts/")) return "KUBEJS_CLIENT";
}

function autoApplyScript(client: BridgeClient, scope: "KUBEJS_SERVER" | "KUBEJS_CLIENT", path: string, root: unknown) {
  applying++;
  publish();
  const operation = autoApplyQueue.then(async () => {
    try {
      if (bridge !== client || !client.live) throw new Error("The bridge disconnected before reload.");
      const watchedPath = root === "instance" && separatePack(workspace) ? undefined : path;
      const reply = await reloadBridge(client, scope, false, watchedPath);
      const payload = JSON.parse(reply.body || "{}");
      if (reply.status >= 300 || payload.success !== true) {
        throw new Error(payload.errors?.join(" ") || payload.error || "Reload failed.");
      }
      await refreshLiveSnapshot(client);
      return { reloaded: true };
    } catch (error) {
      const reloadError = (error as Error).message;
      publish({ type: "log_error", payload: { message: reloadError } });
      return { reloaded: false, reloadError };
    } finally {
      applying--;
      publish();
    }
  });
  autoApplyQueue = operation.then(() => {});
  return operation;
}

async function prepareLaunch(config: WorkspaceConfig, id: string, force: boolean) {
  let sync: PakkuSyncResult | undefined;
  if (separatePack(config)) {
    cliOutput("Syncing pack files.", "stdout");
    sync = await syncPakkuToInstance(config.packPath!, config.instancePath!, cliOutput);
    if (sync.failed.length && !force) return { failed: sync.failed, count: sync.conflicts.length };
  }
  if (workspace !== config) throw new Error("The workspace changed during launch.");
  const { instance } = findPrismInstance(config.prismRoot, id);
  if (!instance.loader || !instance.minecraftVersion || !findBridgeJar(instance.loader, instance.minecraftVersion)) {
    cliOutput("No bridge JAR is available. Starting offline.", "stdout");
  } else if (!instance.bridgeInstalled || instance.bridgeOutdated) {
    cliOutput("Installing the bridge.", "stdout");
    installBridgeToInstance(config.prismRoot, id);
  } else cliOutput("The bridge is up to date.", "stdout");
  return { count: sync?.conflicts.length ?? 0 };
}

async function playGame({ restart, force }: { restart: boolean; force: boolean }) {
  if (gameAction || applying || connecting) return failure("A bridge action is already in progress.", 409);
  if (!restart && bridge?.live) return failure("The game is already live.", 409);
  const config = workspace;
  if (!config.instancePath) return failure("Link a Prism instance first.", 409);
  gameAction = true;
  publish();
  try {
    cliOutput("Finding the linked Prism instance.", "stdout");
    const { groups } = await listPrismInstances(config.prismRoot);
    const linked = realpathSync(config.instancePath);
    const instance = groups.flatMap(({ instances }) => instances)
      .find(({ instancePath }) => existsSync(instancePath) && realpathSync(instancePath) === linked);
    if (!instance) return failure("The linked folder does not match a Prism instance.", 404);
    function checkWorkspace() {
      if (workspace !== config) throw new Error("The workspace changed during launch.");
    }
    checkWorkspace();
    if (restart && bridge?.live) {
      cliOutput("Closing Minecraft.", "stdout");
      const client = bridge;
      const result = await client.quit();
      if (!result.ok) throw new Error(result.message || "Minecraft did not accept the quit request.");
      const deadline = Date.now() + 15000;
      while (client.live && Date.now() < deadline) await Bun.sleep(Math.min(400, deadline - Date.now()));
      if (client.live) return failure("Minecraft did not close within 15 seconds.", 504);
    }
    checkWorkspace();
    const { failed, count } = await prepareLaunch(config, instance.id, force);
    if (failed) return Response.json({ error: "Some pack files failed to install.", failed, canForce: true }, { status: 409 });
    checkWorkspace();
    cliOutput("Launching " + instance.name + ".", "stdout");
    const result = await launchPrism(config, {
      instanceDir: instance.id, world: config.prismDefaultWorld ?? undefined,
    }, cliOutput);
    if (!result.ok) throw new Error(result.stderr.trim() || "Prism could not launch the instance.");
    return Response.json({ ok: true, message: `Launching ${instance.name}.` + (count ? ` ${count} instance ${count === 1 ? "file differs" : "files differ"} from the pack.` : "") });
  } finally {
    gameAction = false;
    publish();
  }
}

async function connectBridge(instancePath: string, readyClient?: BridgeClient) {
  if (connecting || gameAction) throw new Error("A bridge action is already in progress.");
  connecting = true;
  let next: BridgeClient | undefined;
  const generation = workspaceGeneration;
  try {
    const client = readyClient ?? await BridgeClient.fromPath(instancePath);
    const revision = restartRevision;
    const health = await client.worldHealth().catch(() => undefined);
    next = client;
    const previous = store.header(client.snapshotId);
    const predictions = previous
      ? (await analyzeOverlay(workspace, { ...previous, items: store.list("items", client.snapshotId) })).summary.virtualItems
      : [];
    const snapshot = await client.snapshot();
    await client.connect((event) => {
      if (bridge !== client) return;
      publish(event);
      if (event.type === "world_changed") void pollBridge();
      if (event.type === "registry_diff" || (event.type === "reload_finished" && event.payload?.success && !applying)) {
        void refreshLiveSnapshot(client).catch(() => {});
      }
    }, () => {
      if (bridge === client) publish();
    });
    if (generation !== workspaceGeneration) throw new Error("The workspace changed during connection.");
    store.save(snapshot, true);
    const newSession = !bridge || (!bridge.live && !bridge.sameSession(client));
    bridge?.close();
    bridge = client;
    if (newSession && revision === restartRevision) restartRequired = false;
    waitingForWorld = !health?.loaded;
    capturedWorld = health?.generation;
    reconciliationIssues = reconcileOverlay(predictions, snapshot);
    publish();
  } catch (error) {
    next?.close();
    throw error;
  } finally {
    connecting = false;
  }
}

function failure(error: string, status = 400) {
  return Response.json({ error }, { status });
}

const pngHeaders = { "Content-Type": "image/png", "Cache-Control": "public, max-age=3600" };

function png(bytes: Uint8Array | undefined, error: string) {
  return bytes ? new Response(Uint8Array.from(bytes), { headers: pngHeaders }) : failure(error, 404);
}

async function executeRunConfig(config: RunConfig): Promise<RunConfigExecutionResult> {
  const identity = { configId: config.id, name: config.name };
  try {
    switch (config.kind) {
      case "prism_launch": {
        const path = workspace.instancePath ?? "";
        const folder = basename(path);
        const instanceDir = config.instanceDir ??
          (folder === "minecraft" || folder === ".minecraft" ? basename(dirname(path)) : folder);
        const current = workspace;
        const { instance } = findPrismInstance(current.prismRoot, instanceDir);
        if (config.syncBeforeLaunch !== false && path && existsSync(instance.instancePath) &&
            realpathSync(instance.instancePath) === realpathSync(path)) {
          const { failed } = await prepareLaunch(current, instance.id, false);
          if (failed) throw new Error("Some pack files failed to install.");
        }
        if (workspace !== current) throw new Error("The workspace changed during launch.");
        const result = await launchPrism(workspace, {
          instanceDir, updateBridge: false, world: config.world ?? workspace.prismDefaultWorld ?? undefined, background: config.background,
        }, cliOutput);
        if ("running" in result) return { ...identity, ok: true, message: "Prism Launcher started." };
        return { ...identity, ok: result.ok, exitCode: result.exitCode,
          message: result.ok ? "Prism Launcher exited." : `Prism Launcher exited with code ${result.exitCode}.` };
      }
      case "sync_and_reload": {
        if (!bridge?.live) throw new Error("Connect to a live bridge first.");
        const synced = separatePack(workspace);
        if (synced) await syncOverrides(workspace);
        const result = await reloadBridge(bridge, config.reloadScope ?? "SERVER_DATA", synced);
        const payload = JSON.parse(result.body || "{}");
        if (result.status < 200 || result.status >= 300 || payload.success !== true) {
          throw new Error(payload.errors?.join(" ") || "Reload failed.");
        }
        return { ...identity, ok: true, message: "Reload complete." };
      }
      case "rescan":
        if (!workspaceRoot(workspace)) throw new Error("Set a pack or instance folder first.");
        scanWorkspace(workspace);
        publish();
        return { ...identity, ok: true, message: "Workspace scan complete." };
      case "pakku":
      case "custom_command": {
        const cwd = config.cwd === "instance" ? workspace.instancePath : workspace.packPath;
        if (config.kind === "custom_command" && !cwd) {
          throw new Error(config.cwd === "instance" ? "Set the instance folder first." : "Set the pack source folder first.");
        }
        const result = config.kind === "pakku"
          ? await runPakku(workspace, { action: config.pakkuAction ?? "fetch", args: config.pakkuArgs }, cliOutput)
          : await start([config.command!, ...(config.args ?? [])], cwd!, cliOutput);
        return { ...identity, ok: result.ok, exitCode: result.exitCode,
          message: `Command exited with code ${result.exitCode}.` };
      }
    }
  } catch (error) {
    return { ...identity, ok: false, message: error instanceof Error ? error.message : "Could not run the configuration." };
  }
}

function saveWorkspace(updated: WorkspaceConfig, scan = true) {
  const root = workspaceRoot(updated);
  const rootChanged = workspaceRoot(workspace) !== root;
  const next = rootChanged ? openStore(root) : store;
  let scanned: ReturnType<typeof scanWorkspaceSnapshot> | undefined;
  try {
    if (scan && root) scanned = scanWorkspaceSnapshot(updated);
    if (root && rootChanged) loadRunConfigs(root);
    persistWorkspace(updated);
  } catch (error) {
    if (next !== store) next.close();
    throw error;
  }
  if (next !== store) {
    store.close();
    store = next;
  }
  if (scanned) store.save(scanned, true);
  else if (scan && workspaceRoot(workspace)) store.activate(sampleId);
  if (workspace.packPath !== updated.packPath || workspace.instancePath !== updated.instancePath) {
    reconciliationIssues = [];
    workspaceGeneration++;
    bridge?.close();
    bridge = undefined;
    restartRequired = false;
  }
  workspace = updated;
  if (rootChanged) watcher.start(workspaceRoot(workspace));
  publish();
}

async function createVersion(body: Record<string, unknown>, config: WorkspaceConfig) {
  const version = await validateBranchName(typeof body.version === "string" ? body.version.trim() : undefined);
  const branchCreated = body.createGitBranch === true;
  if (config !== workspace) return failure("The workspace changed. Try again.", 409);
  const updatePakku = body.updatePakkuVersion === true ? preparePakkuVersion(config.packPath, version) : undefined;
  if (branchCreated) await checkoutGitBranch(config, { branch: version, create: true });
  if (config !== workspace) return failure("The workspace changed. Try again.", 409);

  const source = activeSnapshot();
  const { metadata } = source;
  const hasBaseline = store.snapshots(!workspaceRoot(config)).some(
    (snapshot) => snapshot.frozen && (snapshot.versionLabel ?? snapshot.id) === (metadata.versionLabel ?? metadata.id),
  );
  const baseline = body.freezeCurrent === true && !metadata.frozen && !hasBaseline
    ? { ...source, metadata: { ...metadata, id: crypto.randomUUID(), versionLabel: metadata.versionLabel ?? metadata.id,
      frozen: true, capturedAt: new Date().toISOString() } }
    : undefined;
  const pakkuUpdated = updatePakku?.() ?? false;
  store.startVersion(source, version, baseline);
  const result: CreateVersionResult = {
    version, branchCreated, branch: branchCreated ? version : undefined,
    pakkuUpdated, frozenBaselineId: baseline?.metadata.id, status: status(),
  };
  publish({ type: "status", payload: result.status });
  return Response.json(result, { status: 201 });
}

async function releaseVersion(body: Record<string, unknown>, config: WorkspaceConfig) {
  if (config !== workspace) return failure("The workspace changed. Try again.", 409);
  const version = typeof body.version === "string" ? body.version.trim() : "";
  if (!version || version.length > 80 || /[\x00-\x1f]/.test(version)) {
    return failure("Enter a version label from 1 to 80 characters.");
  }
  for (const key of ["mergeIntoTarget", "createTag", "deleteMergedBranch", "freezeSnapshot", "pushToOrigin"]) {
    if (Object.hasOwn(body, key) && typeof body[key] !== "boolean") return failure(`Enter a boolean for ${key}.`);
  }

  const sourceId = store.activeId;
  const release = await releaseGitVersion(config, { ...body, version } as ReleaseVersionRequest, cliOutput, () => {
    if (config !== workspace) throw new GitReleaseConflict("The workspace changed during the release.");
    if (store.snapshots(false).some((snapshot) => snapshot.frozen && snapshot.versionLabel === version)) {
      cliOutput(`A frozen snapshot for "${version}" already exists.`, "stdout");
      return;
    }
    const source = store.snapshot(sourceId)!;
    const metadata = { ...source.metadata, id: crypto.randomUUID(), versionLabel: version, frozen: true,
      parentSnapshotId: sourceId, capturedAt: new Date().toISOString() };
    store.save({ ...source, metadata });
    cliOutput(`Froze release snapshot "${version}".`, "stdout");
    return metadata.id;
  });
  const result: ReleaseVersionResult = { ...release, status: status() };
  publish({ type: "status", payload: result.status });
  return Response.json(result);
}

async function post(request: Request, path: string) {
  if (path === "/api/workspace/rescan") {
    if (!workspaceRoot(workspace)) return failure("Set a pack or instance folder first.");
    scanWorkspace(workspace);
    publish();
    return Response.json(status());
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return failure("Expected a JSON object.");
  if (path === "/api/handbook/config") {
    const result = await saveHandbookConfig(workspace, body, activeSnapshot().mods);
    requireRestart();
    return Response.json(result);
  }
  if (path === "/api/handbook/trigger" || path === "/api/handbook/rename-group" || path === "/api/handbook/entry" || path === "/api/handbook/entry/delete") {
    const result = path.endsWith("/rename-group") ? await renameHandbookGroup(workspace, activeSnapshot().mods, body)
      : path.endsWith("/trigger") ? saveHandbookTrigger(workspace, body)
      : path.endsWith("/delete") ? deleteHandbookEntry(workspace, body) : saveHandbookEntry(workspace, body);
    if (result && "updated" in result && !result.updated) return Response.json(result);
    let reloadError: string | undefined;
    if (bridge?.live) {
      try {
        const response = await reloadBridge(bridge, "SERVER_DATA", true);
        if (response.status >= 300 || !JSON.parse(response.body || "{}").success) reloadError = "Server data reload failed.";
      } catch (error) {
        reloadError = (error as Error).message;
      }
    }
    return Response.json({ ...result, reloadError });
  }
  if (path === "/api/obliterator" || path === "/api/obliterator/toggle") {
    const write = path.endsWith("/toggle") ? toggleObliteratorEntry : saveObliteratorConfig;
    const result = write(workspace, body, activeSnapshot().mods);
    requireRestart();
    if (result.rootKind === "pack" && separatePack(workspace)) await syncObliteratorToInstance(workspace);
    return Response.json(result);
  }
  if (path === "/api/obliterator/sync") return Response.json(await syncObliteratorToInstance(workspace));
  if (path === "/api/platforms/check-updates") return Response.json(await checkPlatformUpdates(workspace.packPath, body.force === true));
  if (path === "/api/run-configs") return Response.json(saveRunConfigs(workspaceRoot(workspace), body));
  if (path === "/api/run-configs/execute") {
    if (typeof body.id !== "string" || !body.id) return failure("Enter a configuration ID.");
    const config = loadRunConfigs(workspaceRoot(workspace)).configs.find(({ id }) => id === body.id);
    if (!config) return failure("Configuration not found.", 404);
    if (cliRunning) return failure("A command is already running.", 409);
    cliRunning = true;
    try {
      return Response.json(await executeRunConfig(config));
    } finally {
      cliRunning = false;
    }
  }
  if (/^\/api\/git\/(init|stage|unstage|discard|commit|rollback|checkout|branch_delete|merge|remote)$/.test(path)) {
    return Response.json(await gitAction(workspace, path.slice("/api/git/".length), body, cliOutput));
  }
  if (path === "/api/assets/jar") {
    const input = string(body.minecraftJarPath);
    if (!input || input.includes("\0")) return failure("Enter a valid path to a Minecraft client JAR.");
    const minecraftJarPath = resolve(input);
    const error = validateMinecraftJar(minecraftJarPath);
    if (error) return failure(error);
    const updated = { ...workspace, minecraftJarPath };
    saveWorkspace(updated, !!workspaceRoot(updated));
    return Response.json(assetSetupStatus(workspace));
  }
  if (path === "/api/setup/client-jar") return Response.json({ minecraftJarPath: await downloadClient(body.version) });
  if (path === "/api/setup") {
    const result = setup(workspace, body);
    if (!body.preview) {
      const { packPath, instancePath, prismRoot, minecraftJarPath } = result.workspace;
      saveWorkspace(loadWorkspaceSettings(result.workspace, { packPath, instancePath, prismRoot, minecraftJarPath }));
      result.workspace = workspace;
    }
    return Response.json(result);
  }
  if (path === "/api/workspace/browse") return browsePath(body);
  if (path === "/api/workspace") {
    const changes: Partial<WorkspaceConfig> = {};
    for (const key of ["packPath", "instancePath", "prismRoot", "minecraftJarPath"] as const) {
      if (!Object.hasOwn(body, key)) continue;
      const value = body[key];
      if (value !== null && (typeof value !== "string" || value.includes("\0"))) {
        return failure("Enter valid workspace paths.");
      }
      const path = string(value);
      changes[key] = path ? resolve(path) : null;
    }
    if (changes.minecraftJarPath && changes.minecraftJarPath !== workspace.minecraftJarPath) {
      const error = validateMinecraftJar(changes.minecraftJarPath);
      if (error) return failure(error);
    }
    if (Object.hasOwn(body, "prismExecutable")) {
      const value = body.prismExecutable;
      if (value !== null && (typeof value !== "string" || /[\x00-\x1f]/.test(value))) {
        return failure("Enter a valid Prism executable path or command.");
      }
      changes.prismExecutable = string(value) ?? null;
    }
    if (Object.hasOwn(body, "prismTestGroup")) {
      const value = body.prismTestGroup;
      if (value !== null && !validGroup(value)) return failure("Enter a valid Prism group.");
      changes.prismTestGroup = string(value) ?? null;
    }
    if (Object.hasOwn(body, "prismDefaultWorld")) {
      changes.prismDefaultWorld = body.prismDefaultWorld === null ? null : validatePrismWorld(body.prismDefaultWorld);
    }
    if (Object.hasOwn(body, "autoConnectBridge")) {
      if (typeof body.autoConnectBridge !== "boolean") return failure("Use a boolean for automatic bridge connection.");
      changes.autoConnectBridge = body.autoConnectBridge;
    }
    const scan = ["packPath", "instancePath", "minecraftJarPath"].some((key) => Object.hasOwn(body, key));
    const selection = { ...workspace, ...changes };
    const updated = workspaceRoot(selection) === workspaceRoot(workspace)
      ? selection
      : loadWorkspaceSettings(selection, changes);
    if (changes.instancePath && !Object.hasOwn(body, "minecraftJarPath")) {
      try {
        const { instance } = findPrismInstance(updated.prismRoot, changes.instancePath);
        if (instance.minecraftVersion) updated.minecraftJarPath = findClientJar(instance.minecraftVersion, updated.prismRoot) ?? updated.minecraftJarPath;
      } catch (error) { if (!(error instanceof PrismNotFound)) throw error; }
    }
    saveWorkspace(updated, scan);
    return Response.json(workspace);
  }
  if (path === "/api/kubejs/script") {
    try {
      const script = createKubeJsScript(workspace, body);
      if (script.root === "pack") await mirrorPackFileToInstance(workspace, script.relativePath, instanceRelativePath(script.relativePath));
      return Response.json(script, { status: 201 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return failure("A script with this name already exists.", 409);
      throw error;
    }
  }
  if (path === "/api/kubejs/insert" || path === "/api/kubejs/recipe") {
    if ((body.autoApply !== undefined && typeof body.autoApply !== "boolean") ||
        (body.syncAndReload !== undefined && typeof body.syncAndReload !== "boolean")) {
      return failure("Invalid auto-apply option.");
    }
    const write = path.endsWith("/recipe") ? writeKubeJsRecipeStatements : insertKubeJsSnippet;
    const result = write(workspace, body);
    if (result.reloadError) return Response.json(result);
    const scope = kubeJsReloadScope(result.relativePath);
    try {
      if (result.root === "pack") {
        await mirrorPackFileToInstance(workspace, result.relativePath, instanceRelativePath(result.relativePath));
      }
      const client = bridge;
      if (client?.live && scope && body.autoApply !== false && body.syncAndReload !== false) {
        Object.assign(result, await autoApplyScript(client, scope, result.relativePath, result.root));
      }
    } catch (error) {
      Object.assign(result, { reloaded: false, reloadError: (error as Error).message });
    }
    return Response.json(result);
  }
  if (path === "/api/file") {
    const { path: file, content, original, syncAndReload } = body;
    if (typeof file !== "string") return failure("Enter a relative path inside the workspace.");
    if (syncAndReload !== undefined && typeof syncAndReload !== "boolean") {
      return failure("Invalid sync and reload option.");
    }
    const configWorkspace = configFileWorkspace(workspace, file, body.rootKind) ??
      obliteratorFileWorkspace(workspace, file, body.rootKind);
    const script = configWorkspace || body.rootKind === undefined ? undefined : kubeJsScriptFile(workspace, file, body.rootKind);
    const fileWorkspace = configWorkspace ?? (script ? { ...workspace, packPath: script.workspacePath } : workspace);
    const scriptScope = kubeJsReloadScope(file);
    const restart = classifyReloadScope(instanceRelativePath(file)) === "GAME_RESTART";
    const scope = fileReloadScope(workspace, file);
    const client = bridge;
    if (syncAndReload && (!client?.live || !(scriptScope ?? scope))) {
      return failure("Sync and reload requires a live bridge and a file that supports live reload.", 409);
    }
    writeWorkspaceFile(fileWorkspace, file, content, original, body.root);
    if (restart) requireRestart();
    try {
      if (body.rootKind !== "instance") {
        if (basename(file) === "item_obliterator.json5" && separatePack(workspace) && obliteratorFileWorkspace(workspace, file, "pack")) {
          await syncObliteratorToInstance(workspace);
        } else {
          await mirrorPackFileToInstance(workspace, file, script?.instanceRelativePath ??
            (scriptScope || instanceRelativePath(file).startsWith("kubejs/") ? instanceRelativePath(file) : undefined));
        }
      }
      if (client?.live && scriptScope && syncAndReload !== false) {
        return Response.json({ saved: true, ...await autoApplyScript(client, scriptScope, file, body.rootKind) });
      }
      if (syncAndReload && client && scope) {
        const syncedOverrides = separatePack(workspace);
        if (syncedOverrides) await syncOverrides(workspace);
        const result = await reloadBridge(client, scope, syncedOverrides);
        const payload = JSON.parse(result.body || "{}");
        return Response.json({ saved: true, reloaded: payload.success === true,
          reloadError: payload.success === true ? undefined : payload.errors?.join(" ") || "Reload failed." });
      }
      return Response.json({ saved: true });
    } catch (error) {
      return Response.json({ saved: true, reloaded: false, reloadError: (error as Error).message });
    }
  }
  if (path === "/api/overlay/reconcile") {
    if (!bridge?.live) return failure("The bridge is offline.", 409);
    const client = bridge;
    const generation = workspaceGeneration;
    const [result, snapshot] = await Promise.all([overlay(), client.snapshot()]);
    if (client !== bridge || generation !== workspaceGeneration) return failure("The workspace or bridge changed.", 409);
    reconciliationIssues = reconcileOverlay(result.predictions, snapshot);
    publish();
    return Response.json({ reconciliationIssues: [...result.summary.reconciliationIssues, ...reconciliationIssues] });
  }
  if (path === "/api/cli/prism/launch") {
    const result = await launchPrism(workspace, body, cliOutput);
    return Response.json(result, { status: "running" in result ? 202 : 200 });
  }
  if (path === "/api/pakku/metadata" || path === "/api/pakku/project-side") {
    if (cliRunning) return failure("A command is already running.", 409);
    if (path === "/api/pakku/project-side") return Response.json(updatePakkuProjectSide(workspace.packPath, body));

    const summary = updatePakkuMetadata(workspace.packPath, body);
    if (store.activeId.startsWith("workspace-")) {
      store.updateActiveMetadata({
        ...(Object.hasOwn(body, "version") && { versionLabel: summary.version ?? "working" }),
        ...(summary.hasLockfile && Object.hasOwn(body, "mcVersions") && {
          minecraftVersion: summary.minecraftVersion ?? "unknown",
        }),
        ...(summary.hasLockfile && Object.hasOwn(body, "loaders") && { loader: summary.loader ?? null }),
      });
    }
    publish();
    return Response.json(summary);
  }
  if (path === "/api/cli/pakku") {
    if (cliRunning) return failure("A command is already running.", 409);
    cliRunning = true;
    try {
      return Response.json(await runPakku(workspace, body, cliOutput));
    } finally {
      cliRunning = false;
    }
  }
  if (path === "/api/workspace/sync-resolve") return Response.json(await resolveSync(workspace, body.paths, body.action));
  if (path === "/api/workspace/sync-overrides") return Response.json(await syncOverrides(workspace));
  if (path === "/api/prism/instances") {
    const { packPath } = workspace;
    const pack = pakkuSummary(packPath);
    const requestedLoader = body.loader === "fabric" ? "fabric" : "neoforge";
    const packLoaderVersion = pack.loaders?.[requestedLoader];
    const hasLoaderVersion = typeof body.loaderVersion === "string" && body.loaderVersion.trim().length > 0;
    const instance = await createPrismInstance(workspace.prismRoot, {
      minecraftVersion: pack.mcVersions?.[0],
      group: workspace.prismTestGroup ?? undefined,
      ...body,
      loaderVersion: hasLoaderVersion ? body.loaderVersion : packLoaderVersion,
    });
    let sync: PakkuSyncResult | undefined;
    if (body.installPakkuMods === true && packPath && pack.hasLockfile) {
      try {
        sync = await syncPakkuToInstance(packPath, instance.instancePath, cliOutput);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        cliOutput(reason, "stderr");
        sync = { removed: 0, conflicts: [], installed: 0, cached: 0, failed: [{ name: "Pack sync", reason }], overridesCopied: 0 };
      }
    }
    if (body.linkAsActive === true) saveWorkspace({ ...workspace, instancePath: instance.instancePath });
    return Response.json({ ...instance, sync }, { status: 201 });
  }
  if (path === "/api/prism/instances/sync-pack") {
    const { packPath, instancePath, prismRoot } = workspace;
    if (!packPath || !pakkuSummary(packPath).hasLockfile) throw new Error("Set a pack folder with a Pakku lockfile.");
    const dir = body.dir ?? instancePath;
    if (!dir) throw new Error("Select an instance to sync.");
    let folder: string | undefined;
    try {
      folder = findPrismInstance(prismRoot, dir).folder;
    } catch (error) {
      if (!(error instanceof PrismNotFound) || dir !== instancePath) throw error;
    }
    const target = folder ? minecraftPath(folder) : dir;
    if (folder) mkdirSync(target, { recursive: true });
    const result = await syncPakkuToInstance(packPath, target, cliOutput);
    const activePath = workspace.instancePath;
    const active = activePath && existsSync(activePath) && realpathSync(activePath);
    if (active && (active === realpathSync(target) || (folder && active === realpathSync(folder)))) {
      scanWorkspace({ ...workspace, instancePath: target });
      publish();
    }
    return Response.json(result);
  }
  if (path === "/api/prism/instances/update") return Response.json(updatePrismInstance(workspace.prismRoot, body));
  if (path === "/api/prism/instances/install-bridge") {
    return Response.json(installBridgeToInstance(workspace.prismRoot, body.dir));
  }
  if (path === "/api/progression/stage" || path === "/api/progression/equipment-stage") {
    const snapshot = activeSnapshot();
    const root = workspaceRoot(workspace);
    const equipment = equipmentProgression(snapshot, loadEquipmentStages(root));
    saveEquipmentStage(root, body, (id) => equipment.tiers.some((tier) => tier.id === id));
    return Response.json({ saved: true });
  }
  if (path === "/api/progression/milestones") {
    return Response.json(saveMilestone(workspaceRoot(workspace), body, (id) => store.list("items").some((item) => item.id === id)));
  }
  if (path === "/api/notes") return Response.json(saveNote(workspaceRoot(workspace), body));
  if (path === "/api/versions/release") {
    const config = workspace;
    return queueGitOperation(() => releaseVersion(body, config));
  }
  if (path === "/api/versions/create") {
    const config = workspace;
    return queueGitOperation(() => createVersion(body, config));
  }
  if (path === "/api/snapshots/active") {
    if (typeof body.id !== "string") return failure("Enter a snapshot ID.");
    if ((workspaceRoot(workspace) && isSampleSnapshot(body.id)) || !store.activate(body.id)) return failure("Snapshot not found.", 404);
    publish();
    return Response.json(status());
  }
  if (path === "/api/snapshots") {
    const versionLabel = typeof body.versionLabel === "string" ? body.versionLabel.trim() : "";
    if (!versionLabel || versionLabel.length > 80 || /[\x00-\x1f]/.test(versionLabel)) {
      return failure("Enter a version label from 1 to 80 characters.");
    }
    if (store.snapshots(!workspaceRoot(workspace)).some((snapshot) => snapshot.versionLabel === versionLabel)) {
      return failure("This version label already exists.", 409);
    }
    const source = activeSnapshot();
    const metadata = { ...source.metadata, id: crypto.randomUUID(), versionLabel, frozen: true,
      parentSnapshotId: source.metadata.id, capturedAt: new Date().toISOString() };
    store.save({ ...source, metadata });
    publish();
    return Response.json(metadata, { status: 201 });
  }
  if (path === "/api/bridge/command") {
    const command = typeof body.command === "string" ? body.command.trim().replace(/^\//, "").trim() : "";
    if (!command || command.length > 2000 || /[\x00-\x1f]/.test(command)) return failure("Enter a valid in-game command.");
    if (!bridge?.live) return failure("The bridge is offline.", 409);
    return Response.json(await bridge.command(command));
  }
  if (path === "/api/bridge/boot" || path === "/api/bridge/restart") {
    return playGame({ restart: path.endsWith("/restart"), force: body.force === true });
  }
  if (path === "/api/bridge/refresh") {
    if (!bridge?.live) return failure("The bridge is offline.", 409);
    await refreshLiveSnapshot(bridge);
    return Response.json(status());
  }
  if (path === "/api/bridge/connect") {
    if (typeof body.instancePath !== "string" || !body.instancePath.trim() || body.instancePath.includes("\0")) {
      return failure("Enter a Minecraft instance path.");
    }
    try {
      await connectBridge(body.instancePath.trim());
      return Response.json(status());
    } catch {
      return failure("Could not connect. Check the instance path and make sure Minecraft is running.", 502);
    }
  }
  if (path === "/api/reload") {
    if (body.scope !== "CLIENT_ASSETS" && body.scope !== "SERVER_DATA") return failure("Invalid reload scope.");
    if (!bridge?.live) return failure("The bridge is offline.", 409);
    try {
      const result = await reloadBridge(bridge, body.scope);
      return new Response(result.body || null, {
        status: result.status, headers: { "Content-Type": result.type ?? "application/json" },
      });
    } catch {
      return failure("Could not send reload to the bridge.", 502);
    }
  }
  return failure("Route not found.", 404);
}

function readInteger(url: URL, name: string, fallback: number, min: number, max: number) {
  const raw = url.searchParams.get(name);
  if (raw === null) return fallback;
  if (!/^\d+$/.test(raw)) return;
  const value = Number(raw);
  if (value >= min && value <= max) return value;
}

let cliRunning = false;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(request, server) {
    const url = new URL(request.url);
    if (!["127.0.0.1", "localhost"].includes(url.hostname)) {
      return new Response("Forbidden", { status: 403 });
    }
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) {
      let allowed = false;
      try {
        const parsed = new URL(origin);
        allowed = parsed.protocol === "http:" && ["127.0.0.1", "localhost"].includes(parsed.hostname);
      } catch {}
      if (!allowed) return new Response("Forbidden", { status: 403 });
    }
    if (request.method === "POST") {
      try {
        if (url.pathname === "/api/run-configs" || url.pathname === "/api/run-configs/execute") {
          if (request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
            return failure("Send a JSON request.", 415);
          }
        }
        if (url.pathname.startsWith("/api/handbook/") || url.pathname.startsWith("/api/git/") || url.pathname.startsWith("/api/cli/") || url.pathname === "/api/run-configs/execute" || url.pathname === "/api/versions/release" || url.pathname === "/api/reload" || url.pathname.startsWith("/api/bridge/") || url.pathname === "/api/kubejs/insert" || url.pathname === "/api/kubejs/recipe" || url.pathname === "/api/file" || url.pathname === "/api/workspace/browse") {
          server.timeout(request, 0);
        }
        if (["/api/setup/client-jar", "/api/workspace/sync-resolve", "/api/platforms/check-updates", "/api/prism/instances", "/api/prism/instances/sync-pack"].includes(url.pathname)) {
          server.timeout(request, 0);
        }
        return await post(request, url.pathname);
      } catch (error) {
        if (url.pathname === "/api/prism/instances/sync-pack") {
          cliOutput(error instanceof Error ? error.message : "Could not sync the pack.", "stderr");
        }
        if (error instanceof GitBranchExists || error instanceof GitReleaseConflict) return failure(error.message, 409);
        if (error instanceof PrismNotFound) return failure(error.message, 404);
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return failure("A folder with this name already exists.", 409);
        return failure(error instanceof Error ? error.message : "Could not complete the request.");
      }
    }
    if (request.method !== "GET") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
    }
    if (url.pathname === "/events") {
      if (server.upgrade(request)) return;
      return new Response("WebSocket upgrade required", { status: 426 });
    }
    try {
      if (url.pathname === "/api/git/status") return Response.json(await gitStatus(workspace));
      if (url.pathname === "/api/git/commit") return Response.json(await gitCommitDetail(workspace, url.searchParams.get("hash") ?? ""));
      if (url.pathname === "/api/git/diff") return Response.json(await gitDiff(workspace, url.searchParams));
      if (url.pathname === "/api/kubejs/references") {
        return Response.json({ references: findKubeJsReferences(workspace, url.searchParams.get("id") ?? "") });
      }
      if (url.pathname === "/api/handbook") return Response.json(handbookSummary(workspace, activeSnapshot().mods));
      if (url.pathname === "/api/obliterator") return Response.json(obliteratorSummary(workspace, activeSnapshot().mods));
      if (url.pathname === "/api/kubejs") return Response.json(kubeJsSummary(workspace));
      if (url.pathname === "/api/configs/files") return Response.json({ files: workspaceConfigFiles(workspace) });
      if (url.pathname === "/api/file") {
        const path = url.searchParams.get("path");
        const rootKind = url.searchParams.get("rootKind");
        const configWorkspace = configFileWorkspace(workspace, path, rootKind) ??
          obliteratorFileWorkspace(workspace, path, rootKind);
        const script = configWorkspace || rootKind === null ? undefined : kubeJsScriptFile(workspace, path, rootKind);
        const fileWorkspace = configWorkspace ?? (script ? { ...workspace, packPath: script.workspacePath } : workspace);
        const file = readWorkspaceFile(fileWorkspace, path);
        return Response.json(script || configWorkspace ? { ...file, rootKind, reloadScope: script?.reloadScope } : file);
      }
      if (url.pathname === "/api/overlay") {
        const { summary } = await overlay();
        summary.reconciliationIssues.push(...reconciliationIssues);
        return Response.json(summary);
      }
      if (url.pathname === "/api/assets/status") return Response.json(assetSetupStatus(workspace));
      if (url.pathname === "/api/block-model") {
        const block = url.searchParams.get("block");
        const state = Object.fromEntries((url.searchParams.get("state") ?? "").split(",")
          .map((pair) => pair.split("=")).filter(([key, value, extra]) => key && value && extra === undefined));
        const model = block && resolveBlockModel(workspace, block, state);
        return model ? Response.json(model) : failure("Block model not found.", 404);
      }
      if (url.pathname === "/api/font/minecraft.ttf" || url.pathname === "/api/font/minecraft-alt.ttf") {
        const font = resolveMinecraftFont(workspace, url.pathname.endsWith("-alt.ttf"));
        return font ? new Response(font, {
          headers: { "Content-Type": "font/ttf", "Cache-Control": "public, max-age=3600" },
        }) : failure("Font not found.", 404);
      }
      if (url.pathname === "/api/texture") {
        const path = url.searchParams.get("path");
        return png(path ? resolveTexture(workspace, path) : undefined, "Texture not found.");
      }
      if (url.pathname === "/api/icon") {
        const item = url.searchParams.get("item");
        if (!item) return failure("Icon not found.", 404);
        if (bridge?.live) {
          try {
            const response = await bridge.icon(item);
            if (response.ok && response.headers.get("Content-Type")?.startsWith("image/png")) {
              return new Response(response.body, { headers: pngHeaders });
            }
          } catch {
            // Use local textures when the bridge cannot supply an icon.
          }
        }
        return png(resolveIcon(workspace, item), "Icon not found.");
      }
      if (url.pathname === "/api/run-configs") return Response.json(loadRunConfigs(workspaceRoot(workspace)));
      if (url.pathname === "/api/workspace/sync-status") return Response.json(await syncStatus(workspace));
      if (url.pathname === "/api/workspace/sync-diff") return Response.json(await syncDiff(workspace, url.searchParams.get("path") ?? ""));
      if (url.pathname === "/api/workspace") return Response.json(workspace);
      if (url.pathname === "/api/pack/content") return Response.json(scanPackContent(workspace));
      if (url.pathname === "/api/prism/instances") return Response.json(await listPrismInstances(url.searchParams.has("root") ? url.searchParams.get("root") || null : workspace.prismRoot));
      if (url.pathname === "/api/platforms/updates") return Response.json(cachedPlatformUpdates(workspace.packPath));
      const projectRoute = /^\/api\/platforms\/project\/([^/]+)$/.exec(url.pathname);
      if (projectRoute) {
        const project = await getModrinthProject(decodeURIComponent(projectRoute[1]));
        return project ? Response.json(project) : failure("Modrinth project not found.", 404);
      }
      if (url.pathname === "/api/platforms/icons") {
        const requested = url.searchParams.get("ids");
        let ids: string[];
        if (requested === null) {
          ids = pakkuSummary(workspace.packPath ?? workspace.instancePath).projects.flatMap((project) => {
            const id = project.modrinthId ?? project.modrinthSlug;
            return id ? [id] : [];
          });
        } else {
          const values: unknown = JSON.parse(requested);
          if (!Array.isArray(values) || values.length > 500 ||
            !values.every((id) => typeof id === "string" && /^[\w.-]{1,128}$/.test(id))) {
            return failure("Provide up to 500 Modrinth project IDs or slugs.");
          }
          ids = values;
        }
        return Response.json(await getModrinthIcons(ids));
      }
      if (url.pathname === "/api/platforms/search") {
        const query = url.searchParams.get("q") ?? "";
        if (query.length > 200) return failure("Use a search term of 200 characters or fewer.");
        const { minecraftVersion, loader } = pakkuSummary(workspace.packPath);
        return Response.json(await searchModrinth(query, minecraftVersion, loader ?? undefined));
      }
      if (url.pathname === "/api/pakku") return Response.json(pakkuSummary(workspace.packPath));
      if (url.pathname === "/api/notes") return Response.json(loadNotes(workspaceRoot(workspace)));
      if (url.pathname === "/api/mods/audit") return Response.json(modAudit(
        activeSnapshot(), pakkuSummary(workspace.packPath ?? workspace.instancePath), loadNotes(workspaceRoot(workspace)),
      ));
      if (url.pathname === "/api/progression/equipment") {
        return Response.json(equipmentProgression(activeSnapshot(), loadEquipmentStages(workspaceRoot(workspace))));
      }
      if (url.pathname === "/api/progression") {
        const focus = url.searchParams.get("focus") ?? undefined;
        const depth = readInteger(url, "depth", 3, 1, 5);
        const direction = url.searchParams.get("direction") ?? "requirements";
        if (!depth || (direction !== "requirements" && direction !== "unlocks" && direction !== "both")) {
          return failure("Use a depth from 1 to 5 and a valid direction.");
        }
        const snapshot = activeSnapshot();
        if (focus !== undefined && (!snapshot.items.some(({ id }) => id === focus) ||
            PROGRESSION_EXCLUDED_ITEMS.has(focus))) {
          return failure("Item not found in progression.", 404);
        }
        return Response.json(progression(snapshot, loadMilestones(workspaceRoot(workspace)), { focus, depth, direction }));
      }
    } catch (error) {
      return failure(error instanceof Error ? error.message : "Could not read workspace data.");
    }
    if (url.pathname === "/api/status") return Response.json(status(), { headers: { "X-Lodestone": "1" } });
    if (url.pathname === "/api/snapshots") return Response.json(store.snapshots(!workspaceRoot(workspace)));
    if (url.pathname === "/api/diff") {
      const base = store.snapshot(url.searchParams.get("base") ?? "");
      const target = store.snapshot(url.searchParams.get("target") ?? "");
      if (!base || !target) return failure("Snapshot not found.", 404);
      return Response.json(versionDiff(base, target));
    }
    if (url.pathname === "/api/catalog") {
      const id = url.searchParams.get("id") ?? store.activeId;
      if (!store.header(id)) return failure("Snapshot not found.", 404);
      return Response.json({ items: store.list("items", id), tags: store.list("tags", id) });
    }
    if (url.pathname === "/api/snapshot") return Response.json(activeSnapshot());

    if (url.pathname === "/api/registry/recipe-types") {
      const prefix = url.searchParams.get("q") ?? "";
      const limit = readInteger(url, "limit", 30, 1, 200);
      if (prefix.length > 200 || limit === undefined) return failure("Invalid completion parameters.");
      return Response.json({ entries: store.recipeTypes(prefix, limit) });
    }
    const route = /^\/api\/registry\/([^/]+)(?:\/([^/]+))?$/.exec(url.pathname);
    if (route && isRegistryKind(route[1])) {
      const [, kind, encodedId] = route;
      if (encodedId) {
        let id: string;
        try {
          id = decodeURIComponent(encodedId);
        } catch {
          return Response.json({ error: "Invalid entry ID" }, { status: 400 });
        }
        const detail = store.detail(kind, id, url.searchParams.get("registry") ?? undefined);
        return detail ? Response.json(detail) : Response.json({ error: "Entry not found" }, { status: 404 });
      }
      const limit = readInteger(url, "limit", 50, 1, 200);
      const offset = readInteger(url, "offset", 0, 0, Number.MAX_SAFE_INTEGER - 200);
      const query = url.searchParams.get("q") ?? "";
      if (query.length > 200 || limit === undefined || offset === undefined) {
        return Response.json({ error: "Invalid search parameters" }, { status: 400 });
      }
      const entries = url.searchParams.get("completion") === "true" && (kind === "items" || kind === "tags")
        ? store.complete(kind, query, limit + 1)
        : store.search(kind, query, limit + 1, offset);
      return Response.json({ entries: entries.slice(0, limit), hasMore: entries.length > limit });
    }
    if (url.pathname === "/" || /^\/assets\/[\w.-]+$/.test(url.pathname)) {
      const file = Bun.file(resolve(dist, url.pathname === "/" ? "index.html" : url.pathname.slice(1)));
      if (await file.exists()) return new Response(file);
    }
    return failure("Route not found.", 404);
  },
  websocket: {
    open(socket) {
      socket.subscribe("inspector");
      socket.send(JSON.stringify({ type: "status", payload: status() }));
    },
    message() {},
  },
});

watcher.start(workspaceRoot(workspace));

console.log(`Lodestone server listening at ${server.url}`);
openBrowser(server.url.href);

function autoConnectPath() {
  return workspace.autoConnectBridge === false ? null : workspace.instancePath;
}

async function pollBridge() {
  if (connecting || pollingBridge || gameAction) return;
  const path = autoConnectPath();
  const generation = workspaceGeneration;
  const current = bridge;
  pollingBridge = true;
  try {
    if (current?.live) {
      const health = await current.worldHealth();
      if (bridge !== current || !current.live) return;
      if (!health.loaded) {
        waitingForWorld = true;
        return;
      }
      if (!waitingForWorld && health.generation === capturedWorld) return;
      await refreshLiveSnapshot(current);
      if (bridge === current && current.live) {
        capturedWorld = health.generation;
        waitingForWorld = false;
      }
    } else if (path && existsSync(resolve(path, BRIDGE_CONNECTION_FILE))) {
      const client = await BridgeClient.fromPath(path);
      if ((await client.worldHealth()).loaded && generation === workspaceGeneration && bridge === current &&
          !bridge?.live && !connecting && !gameAction && autoConnectPath() === path) {
        await connectBridge(path, client);
      }
    }
  } catch {
    // Bridge startup and shutdown can make the health endpoint temporarily unavailable.
  } finally {
    pollingBridge = false;
  }
}

setInterval(() => void pollBridge(), 3000).unref();
void pollBridge();
