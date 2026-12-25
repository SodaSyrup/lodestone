export const PROTOCOL_VERSION = 1;
export const BRIDGE_CONNECTION_FILE = ".lodestone/bridge.json";
export const RELOAD_SCOPES = [
  "CLIENT_ASSETS",
  "SERVER_DATA",
  "WORLD_RESTART",
  "GAME_RESTART",
] as const;
export type ReloadScope = (typeof RELOAD_SCOPES)[number];
export type KubeJsScriptBucket = "startup_scripts" | "server_scripts" | "client_scripts";

export type OverrideSide = "common" | "client" | "server" | "instance";
export interface KubeJsScriptEntry {
  overrideSide?: OverrideSide;
  path: string;
  relativePath: string;
  name: string;
  bucket: KubeJsScriptBucket;
  reloadScope: ReloadScope;
  root: "pack" | "instance";
  sizeBytes: number;
}

export interface KubeJsReference {
  overrideSide?: OverrideSide;
  relativePath: string;
  root: "pack" | "instance";
  bucket: KubeJsScriptBucket;
  line: number;
  preview: string;
}

export type KubeJsInsertAction = "remove_recipe" | "remove_output" | "add_tooltip" | "add_tag" | "remove_tag";

export interface KubeJsInsertRequest {
  action: KubeJsInsertAction;
  id: string;
  tagId?: string;
  tooltip?: string;
  autoApply?: boolean;
}

export interface KubeJsInsertResult {
  reloaded?: boolean;
  reloadError?: string;
  relativePath: string;
  root: "pack" | "instance";
  line: number;
  created: boolean;
}

export interface KubeJsRecipeWriteRequest {
  scriptName?: string;
  relativePath?: string;
  root?: "pack" | "instance";
  statements: string[];
  syncAndReload?: boolean;
  autoApply?: boolean;
}

export type KubeJsRecipeWriteResult = KubeJsInsertResult;

export interface KubeJsLogError {
  bucket: KubeJsScriptBucket;
  file?: string;
  line?: number;
  message: string;
}

export interface KubeJsSummary {
  detectedRoots?: Array<{ folder: string; side: OverrideSide; rootKind: "pack" | "instance" }>;
  creationFolders?: { common: string; client: string; server: string; defaultClient: boolean };
  recipeTarget?: { root: "pack" | "instance"; folder: string };
  detected: boolean;
  rootPath: string | null;
  rootKind: "pack" | "instance";
  scripts: KubeJsScriptEntry[];
  errors: KubeJsLogError[];
}

export type Loader = "fabric" | "neoforge";
export type PakkuLoader = Loader | "forge" | "quilt";

export interface BridgeConnection {
  port: number;
  token: string;
  minecraftVersion: string;
  loader: Loader;
  instancePath: string;
}

export interface SnapshotMetadata {
  id: string;
  protocolVersion: typeof PROTOCOL_VERSION;
  capturedAt: string;
  minecraftVersion: string;
  loader: PakkuLoader | null;
  versionLabel?: string;
  frozen?: boolean;
  parentSnapshotId?: string | null;
}

export interface ItemStats {
  maxDamage?: number;
  attackDamage?: number;
  attackSpeed?: number;
  armor?: number;
  armorToughness?: number;
  knockbackResistance?: number;
  miningSpeed?: number;
  enchantmentValue?: number;
  equipmentSlot?: "head" | "chest" | "legs" | "feet" | "mainhand" | "offhand";
}

export interface ItemEntry {
  stats?: ItemStats;
  id: string;
  name: string;
  maxStackSize: number;
  modId?: string;
  tooltip?: string[];
  iconUrl?: string;
}

export interface TagEntry {
  id: string;
  registry: string;
  entries: string[];
}

export type RecipeIngredient = { item: string } | { tag: string };

export interface RecipeEntry {
  id: string;
  type: string;
  ingredients: RecipeIngredient[];
  width?: number;
  height?: number;
  grid?: (RecipeIngredient | null)[];
  cookingTime?: number;
  experience?: number;
  result: { item: string; count: number } | null;
}

export interface WorkspaceConfigFile {
  relativePath: string;
  name: string;
  folder: string;
  side: OverrideSide;
  rootKind: "pack" | "instance";
  sizeBytes: number;
}

export interface ConfigSpecEntry {
  modId: string;
  file: string;
  key: string;
  defaultValue: ConfigValue;
  allowedValues?: (string | number | boolean)[];
  liveValue?: ConfigValue;
  comment?: string;
  range?: { min: number; max: number };
  reloadScope: ReloadScope;
  requiresWorldRestart: boolean;
  requiresGameRestart: boolean;
}

export type ConfigValue = boolean | number | string | ConfigValue[];

export interface BlockProperty {
  name: string;
  values: string[];
}

export interface BlockEntry {
  id: string;
  name: string;
  modId?: string;
  properties: BlockProperty[];
  defaultState: Record<string, string>;
  blockEntityType?: string;
  destroyTime?: number;
  explosionResistance?: number;
  lightEmission?: number;
  requiresCorrectTool?: boolean;
}

export interface BlockModelFace {
  texture: string;
  uv?: [number, number, number, number];
  rotation?: number;
  tintindex?: number;
}

export interface BlockModelElement {
  from: [number, number, number];
  to: [number, number, number];
  rotation?: {
    origin: [number, number, number];
    axis: "x" | "y" | "z";
    angle: number;
    rescale?: boolean;
  };
  shade?: boolean;
  faces: Partial<Record<"down" | "up" | "north" | "south" | "west" | "east", BlockModelFace>>;
}

export interface BlockModelPart {
  x: number;
  y: number;
  uvlock: boolean;
  elements: BlockModelElement[];
}

export interface ResolvedBlockModel {
  parts: BlockModelPart[];
}

export interface EntityEntry {
  id: string;
  name: string;
  modId?: string;
  category: string;
  width: number;
  height: number;
}

export interface LootTableEntry {
  id: string;
  poolsCount: number;
  itemIds: string[];
}

export interface VillagerTradeEntry {
  profession: string;
  level: number;
  listingCount: number;
  sampleOffers: {
    costA: { item: string; count: number };
    costB?: { item: string; count: number };
    result: { item: string; count: number };
  }[];
}

export interface WorldgenSummary {
  biomes: string[];
  dimensions: string[];
  structures: string[];
  placedFeatures: string[];
}

export interface VirtualOverlaySummary {
  virtualItems: Array<{ id: string; name: string; kind: "item" | "block" | "fluid"; sourcePath: string }>;
  configDiffs: Array<{ file: string; key: string; modId?: string; liveValue: string; diskValue: string; reloadScope: ReloadScope }>;
  modJarChanges: Array<{ file: string; modId?: string; name?: string; version?: string; status: "added" | "removed" }>;
  reconciliationIssues: string[];
}

export interface CliActionResult {
  ok: boolean;
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type RunConfigKind = "prism_launch" | "sync_and_reload" | "pakku" | "rescan" | "custom_command";

export interface RunConfig {
  id: string;
  name: string;
  kind: RunConfigKind;
  instanceDir?: string;
  world?: string;
  background?: boolean;
  syncBeforeLaunch?: boolean;
  reloadScope?: ReloadRequest["scope"];
  pakkuAction?: "fetch" | "update" | "export";
  pakkuArgs?: string[];
  command?: string;
  args?: string[];
  cwd?: "pack" | "instance";
}

export interface RunConfigState {
  activeId: string;
  configs: RunConfig[];
}

export interface RunConfigExecutionResult {
  ok: boolean;
  configId: string;
  name: string;
  message: string;
  exitCode?: number;
}

export interface Snapshot {
  blocks?: BlockEntry[];
  entities?: EntityEntry[];
  lootTables?: LootTableEntry[];
  villagerTrades?: VillagerTradeEntry[];
  worldgen?: WorldgenSummary;
  mods?: ModEntry[];
  metadata: SnapshotMetadata;
  items: ItemEntry[];
  tags: TagEntry[];
  recipes: RecipeEntry[];
  configSpecs: ConfigSpecEntry[];
}

export interface ReloadRequest {
  requestId: string;
  scope: "CLIENT_ASSETS" | "SERVER_DATA" | "KUBEJS_SERVER" | "KUBEJS_CLIENT";
}

export interface BridgeCommandResult {
  ok: boolean;
  command: string;
  output: string[];
}

export interface ReloadResult extends ReloadRequest {
  success: boolean;
  errors: string[];
}

export interface RegistryEntries {
  items: ItemEntry;
  tags: TagEntry;
  recipes: RecipeEntry;
}
export type RegistryKind = keyof RegistryEntries;
export type RegistryEntry = RegistryEntries[RegistryKind];

export type BridgeEvent =
  | { type: "world_changed"; payload: { worldLoaded: boolean; worldGeneration?: number } }
  | { type: "reload_started"; payload: ReloadRequest }
  | { type: "reload_finished"; payload: ReloadResult }
  | {
      type: "registry_diff";
      payload: {
        snapshotId: string;
        registry: RegistryKind;
        added: string[];
        changed: string[];
        removed: string[];
      };
    }
  | { type: "log_error"; payload: { message: string; path?: string } };

export interface PendingChange {
  path: string;
  scope: ReloadScope;
}

export interface InspectorStatus {
  restartRequired?: boolean;
  applying?: boolean;
  connection: "offline" | "live";
  sample: boolean;
  snapshot: SnapshotMetadata;
  pendingChanges: PendingChange[];
}

export interface CreateVersionRequest {
  version: string;
  createGitBranch?: boolean;
  updatePakkuVersion?: boolean;
  freezeCurrent?: boolean;
}

export interface CreateVersionResult {
  version: string;
  branchCreated: boolean;
  branch?: string;
  pakkuUpdated: boolean;
  frozenBaselineId?: string;
  status: InspectorStatus;
}

export interface ReleaseVersionRequest {
  version: string;
  tagName?: string;
  targetBranch?: string;
  mergeIntoTarget?: boolean;
  createTag?: boolean;
  deleteMergedBranch?: boolean;
  freezeSnapshot?: boolean;
  pushToOrigin?: boolean;
}

export interface ReleaseVersionResult {
  version: string;
  tagName?: string;
  targetBranch?: string;
  mergedFromBranch?: string;
  deletedBranch?: string;
  frozenSnapshotId?: string;
  pushed: boolean;
  status: InspectorStatus;
}

export interface RegistryDetail {
  entry: RegistryEntry;
  items: ItemEntry[];
  tags: TagEntry[];
  recipes: RecipeEntry[];
}

export interface EntryDiff<T> {
  added: T[];
  removed: T[];
  changed: { before: T; after: T }[];
}

export interface VersionDiff {
  base: SnapshotMetadata;
  target: SnapshotMetadata;
  items: EntryDiff<ItemEntry>;
  tags: EntryDiff<TagEntry>;
  recipes: EntryDiff<RecipeEntry>;
  mods: { added: ModEntry[]; removed: ModEntry[]; changed: Array<{ id: string; before: ModEntry; after: ModEntry }> };
  configs: { changed: Array<{ file: string; key: string; modId: string; before: ConfigValue; after: ConfigValue }> };
  changelog: string;
}

export type InspectorEvent = BridgeEvent
  | { type: "status"; payload: InspectorStatus }
  | { type: "cli_output"; payload: { message: string; stream: "stdout" | "stderr" } };

export interface ModDependency {
  id: string;
  required?: boolean;
  version?: string;
}

export interface ModEntry {
  id: string;
  jarFile?: string;
  name: string;
  version?: string;
  side?: string;
  source?: string;
  dependencies?: ModDependency[];
  isLibrary?: boolean;
}

export interface DetectedMinecraftJar {
  path: string;
  version: string;
  source: "prism" | "minecraft" | "custom";
  valid: boolean;
}

export interface AssetSetupStatus {
  configured: boolean;
  valid: boolean;
  minecraftJarPath: string | null;
  version: string | null;
  error?: string;
  detectedJars: DetectedMinecraftJar[];
}

export interface WorkspaceConfig {
  minecraftJarPath: string | null;
  packPath: string | null;
  instancePath: string | null;
  prismRoot: string | null;
  prismExecutable?: string | null;
  prismTestGroup?: string | null;
  prismDefaultWorld?: string | null;
  autoConnectBridge?: boolean;
}

export interface PrismInstance {
  id: string;
  name: string;
  instancePath: string;
  minecraftVersion: string | null;
  loader: Loader | null;
  loaderVersion: string | null;
  hasBridge: boolean;
  bridgeInstalled: boolean;
  bridgeAvailable?: boolean;
  bridgeOutdated?: boolean;
  worlds: string[];
  minMemoryMb?: number;
  maxMemoryMb?: number;
  javaPath?: string;
  notes?: string;
}

export interface PrismGroupSummary {
  name: string | null;
  instances: PrismInstance[];
}

export interface PrismListResponse {
  root: string | null;
  detectedExecutable: string | null;
  detectedRoot: string | null;
  groups: PrismGroupSummary[];
}

export interface CreatePrismInstanceRequest {
  name: string;
  minecraftVersion: string;
  loader: Loader;
  loaderVersion?: string;
  group?: string;
  installBridge?: boolean;
  installPakkuMods?: boolean;
  minMemoryMb?: number;
  maxMemoryMb?: number;
  linkAsActive?: boolean;
}

export interface UpdatePrismInstanceRequest {
  dir: string;
  name?: string;
  group?: string | null;
  minMemoryMb?: number;
  maxMemoryMb?: number;
  javaPath?: string;
  notes?: string;
}

export interface SyncConflict {
  path: string;
  reason: "instance-changed" | "both-changed" | "untracked" | "removed-from-pack" | "duplicate-mod";
  canCopy: boolean;
}

export interface PakkuSyncResult {
  removed: number;
  conflicts: SyncConflict[];
  installed: number;
  cached: number;
  failed: Array<{ name: string; reason: string }>;
  overridesCopied: number;
}

export interface PakkuProject {
  id: string;
  name?: string;
  type?: string;
  fileName?: string;
  side?: string;
  version?: string;
  source?: string;
  dependencies?: string[];
  modrinthSlug?: string;
  curseforgeSlug?: string;
  modrinthId?: string;
  curseforgeId?: string;
  sha512?: string;
  currentVersionId?: string;
  updateStrategy?: string;
  modrinthUrl?: string;
  curseforgeUrl?: string;
}

export interface ModUpdateEntry {
  projectId: string;
  platform: "modrinth" | "curseforge";
  status: "up_to_date" | "update_available" | "pinned" | "unsupported" | "unknown";
  currentFile?: string;
  latestVersionNumber?: string;
  latestFileName?: string;
  releaseType?: "release" | "beta" | "alpha";
  datePublished?: string;
  changelog?: string;
  projectUrl?: string;
  iconUrl?: string;
}

export interface PlatformUpdatesResponse {
  checkedAt: string;
  mcVersion: string;
  loader: string;
  updateCount: number;
  pinnedCount: number;
  curseforgeConfigured: boolean;
  entries: Record<string, ModUpdateEntry>;
}

export interface PlatformProjectDetails {
  id: string;
  slug: string;
  title: string;
  description: string;
  iconUrl?: string;
  downloads: number;
  followers: number;
  categories: string[];
  license?: string;
  clientSide?: string;
  serverSide?: string;
  sourceUrl?: string;
  issuesUrl?: string;
  wikiUrl?: string;
  projectUrl: string;
}

export interface PlatformSearchHit {
  platform: "modrinth";
  id: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  downloads: number;
  iconUrl?: string;
  projectUrl: string;
  categories: string[];
}

export interface PakkuPublishConfig {
  modrinth?: string;
  curseforge?: string | number;
  releaseType?: "release" | "beta" | "alpha";
  changelog?: string;
  metadata?: string;
}

export interface PakkuSummary {
  detected: boolean;
  packPath: string | null;
  projectCount: number;
  name?: string;
  version?: string;
  author?: string;
  description?: string;
  publish?: PakkuPublishConfig;
  target?: string;
  mcVersions?: string[];
  loaders?: Record<string, string>;
  hasManifest: boolean;
  hasLockfile: boolean;
  overrides?: string[];
  overrideDirs?: string[];
  detectedOverrideDirs?: string[];
  minecraftVersion?: string;
  loader?: PakkuLoader | null;
  projects: PakkuProject[];
  mods: PakkuProject[];
}

export interface PackNoteEntry {
  targetId: string;
  kind: "mod" | "item" | "recipe" | "tag";
  tags: string[];
  note: string;
  updatedAt: string;
}

export interface ModAuditEntry {
  mod: ModEntry;
  pakkuProjectId?: string;
  updateStrategy?: string;
  customTags: string[];
  note: string;
  side?: string;
  source?: string;
  requiredBy: string[];
  isLibrary: boolean;
  isOrphanLibrary: boolean;
  referencedByRegistries: number;
}

export type ProgressionDirection = "requirements" | "unlocks" | "both";

export const PROGRESSION_STAGES = [
  "Early Game", "Late-Early Game", "Early-Mid Game", "Mid Game",
  "Late-Mid Game", "Early-Late Game", "Late Game",
] as const;

export type ProgressionStage = (typeof PROGRESSION_STAGES)[number];

export interface EquipmentTierEntry {
  id: string;
  name: string;
  namespace: string;
  stage: ProgressionStage;
  autoStage: ProgressionStage;
  stageOverridden: boolean;
  powerScore: number;
  hasLiveStats: boolean;
  stats: {
    swordDamage?: number;
    axeDamage?: number;
    pickaxeSpeed?: number;
    toolDurability?: number;
    totalArmor?: number;
    totalToughness?: number;
    armorDurability?: number;
  };
  balanceFlag?: "overpowered" | "underpowered";
  balanceNote?: string;
  tools: Partial<Record<"pickaxe" | "sword" | "axe" | "shovel" | "hoe", string>>;
  armor: Partial<Record<"helmet" | "chestplate" | "leggings" | "boots", string>>;
  upgradesFrom: string[];
  craftingDepth: number;
}

export interface EquipmentProgressionResponse {
  stages: readonly ProgressionStage[];
  tiers: EquipmentTierEntry[];
}

export interface ProgressionMilestone {
  itemId: string;
  tierName: string;
  stage?: ProgressionStage;
  order: number;
}

export type ProgressionMilestoneChange =
  | ({ action: "pin" } & ProgressionMilestone)
  | { action: "unpin"; itemId: string };

export const PROGRESSION_EXCLUDED_ITEMS: ReadonlySet<string> = new Set([
  "minecraft:air", "minecraft:cave_air", "minecraft:void_air",
]);

export interface ProgressionNode {
  item: ItemEntry;
  depth: number | null;
  workstation: string | null;
  alternateRecipeCount: number;
  bypassRecipes: string[];
  unobtainable: boolean;
}

export interface ProgressionEdge {
  from: string;
  to: string;
  recipeId: string;
  recipeType: string;
  workstation: string;
}

export interface ProgressionGraph {
  focus: string | null;
  milestones: ProgressionMilestone[];
  suggested: ItemEntry[];
  issues: ItemEntry[];
  nodes: ProgressionNode[];
  edges: ProgressionEdge[];
}

export interface GitFileChange {
  path: string;
  indexStatus: string;
  workTreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

export interface GitRefBadge {
  name: string;
  kind: "head" | "local" | "remote" | "tag";
}

export interface GitCommitEntry {
  hash: string;
  shortHash: string;
  parents: string[];
  refs: GitRefBadge[];
  subject: string;
  author: string;
  date: string;
}

export interface GitCommitDetail extends GitCommitEntry {
  body: string;
  files: Array<{ path: string; status: string }>;
}

export interface GitStatusSummary {
  workspaceRoot: string | null;
  isRepo: boolean;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  branches: string[];
  remoteBranches?: string[];
  hasUncommittedChanges?: boolean;
  files: GitFileChange[];
  commits: GitCommitEntry[];
}

export interface GitDiffResult {
  path: string;
  staged: boolean;
  commit?: string;
  diff: string;
}

export type ObliteratorListKey =
  | "blacklisted_items"
  | "only_disable_interactions"
  | "only_disable_attacks"
  | "only_disable_recipes"
  | "blacklisted_nbt";

export interface ObliteratorConfig {
  configVersion: number;
  blacklisted_items: string[];
  blacklisted_nbt: string[];
  only_disable_interactions: string[];
  only_disable_attacks: string[];
  only_disable_recipes: string[];
  use_hashmap_optimizations: boolean;
}

export interface ObliteratorSummary {
  detected: boolean;
  modInstalled: boolean;
  configPath: string | null;
  relativePath: string | null;
  rootKind: "pack" | "instance";
  config: ObliteratorConfig;
  parseError?: string;
}

export interface ObliteratorToggleRequest {
  list: ObliteratorListKey;
  entry: string;
  enabled: boolean;
}

export interface PackContentEntry {
  id: string;
  name: string;
  source: "openloader" | "resourcepack" | "kubejs";
  side: OverrideSide;
  format: "folder" | "zip";
  hasData: boolean;
  hasAssets: boolean;
  packFormat?: number;
  description?: string;
  relativePath: string;
}

export interface EmiStackGroup {
  id: string;
  name: string;
  items: string[];
  tags: string[];
  regexes: string[];
}

export interface PackContentSummary {
  packs: PackContentEntry[];
  stackGroups: EmiStackGroup[];
}

export type HandbookRequirementType = "advancement" | "item" | "structure" | "entry" | "mine" | "craft";
export type HandbookRequirementMode = "lock" | "goal";

export const handbookClasses = ["advancement", "item", "structure", "entry", "mine", "craft"] as const;
export const handbookRequirementFields = [...handbookClasses, "Mine", "Craft", "type", "requirements"] as const;
export const supportsAmount = (kind: HandbookRequirementType) => kind === "item" || kind === "mine" || kind === "craft";

interface RequirementDetails {
  id: string;
  type?: HandbookRequirementMode;
  displayName?: string;
}

export interface HandbookRequirement extends RequirementDetails {
  class: HandbookRequirementType;
  amount?: number;
}

type CountedRequirement = string | (RequirementDetails & { amount?: number });

export interface HandbookEntryData {
  category: string;
  subcategory?: string;
  title: string;
  description: string;
  incompleteDescription?: string;
  type?: HandbookRequirementMode;
  advancement?: string | RequirementDetails;
  entry?: string | RequirementDetails;
  structure?: string | RequirementDetails;
  item?: CountedRequirement;
  mine?: CountedRequirement;
  Mine?: CountedRequirement;
  craft?: CountedRequirement;
  Craft?: CountedRequirement;
  requirements?: HandbookRequirement[];
}

export function handbookRequirements(data: HandbookEntryData): HandbookRequirement[] {
  const rows: HandbookRequirement[] = [];
  for (const kind of handbookClasses) {
    const alias = kind === "mine" ? data.Mine : kind === "craft" ? data.Craft : undefined;
    const value = data[kind] === undefined ? alias : data[kind];
    if (value === undefined) continue;
    const details = typeof value === "string" ? { id: value } : value;
    rows.push({ ...details, class: kind });
  }
  return rows.concat(data.requirements ?? []).map(row => ({
    ...row, type: row?.type === undefined ? data.type ?? "lock" : row.type,
  }));
}

export function parseHandbookEntry(input: Partial<HandbookEntryData>): HandbookEntryData {
  const valid = (value: unknown) => typeof value === "string" && !value.includes("\0");
  const mode = (value: unknown) => value === undefined || value === "goal" || value === "lock";
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected a handbook entry.");
  const data = { category: "General", title: "Unknown Entry", description: "", ...input };
  if (![data.category, data.title, data.description].every(valid) ||
      [data.subcategory, data.incompleteDescription].some(v => v !== undefined && !valid(v)) ||
      !mode(data.type) || (data.requirements !== undefined && !Array.isArray(data.requirements))) {
    throw new Error("Check the handbook entry fields.");
  }
  if (!data.subcategory?.trim()) delete data.subcategory;
  if (data.advancement === "") delete data.advancement;
  for (const row of handbookRequirements(data)) {
    if (!handbookClasses.includes(row.class) || !valid(row.id) || !row.id.trim() || !mode(row.type) ||
        (row.displayName !== undefined && !valid(row.displayName)) ||
        (row.amount !== undefined && (!supportsAmount(row.class) || !Number.isInteger(row.amount) ||
          row.amount < 1 || row.amount > 2147483647))) {
      throw new Error("Check the requirement class, ID, type and amount.");
    }
  }
  return data;
}

export function withHandbookRequirements(data: HandbookEntryData, rows: HandbookRequirement[]): HandbookEntryData {
  const result = { ...data };
  for (const key of handbookRequirementFields) delete result[key];
  const advancement = rows.find(row => row.class === "advancement");
  const entry = rows.find(row => row.class === "entry");
  if (rows.length === Number(!!advancement) + Number(!!entry) &&
      rows.every(row => row.id && row.type !== "goal" && !row.displayName)) {
    if (advancement) result.advancement = advancement.id;
    if (entry) result.entry = { id: entry.id };
  } else {
    result.requirements = rows.map(({ class: kind, id, type, amount, displayName }) => ({
      class: kind, id,
      ...(type === "goal" && { type }),
      ...(supportsAmount(kind) && amount !== undefined && amount > 1 && { amount }),
      ...(displayName && { displayName }),
    }));
  }
  return result;
}

export interface HandbookEntry {
  id: string;
  namespace: string;
  entryPath: string;
  relativePath: string;
  rootKind: "pack" | "instance";
  packName: string;
  data: HandbookEntryData;
}

export interface HandbookConfig {
  loadDefaultEntries: boolean;
  hideLockedCategories: boolean;
  reduceRuneMotion?: boolean;
  entryToastDelayTicks?: number;
}

export interface HandbookRenameGroupRequest {
  category: string;
  subcategory?: string;
  nextName: string;
}

export interface HandbookRenameGroupResult {
  updated: number;
  summary: HandbookSummary;
}

export type HandbookTriggerKind = "has_items" | "visit_biome" | "visit_structure" | "kill_entity" | "consume_item" | "enter_dimension";

export interface HandbookTriggerSpec {
  kind: HandbookTriggerKind;
  targets: string[];
  match?: "any" | "all";
}

export interface HandbookSaveTriggerRequest {
  advancementId: string;
  trigger: HandbookTriggerSpec;
  packBaseDir?: string;
  rootKind?: "pack" | "instance";
}

export interface HandbookSummary {
  advancementTriggers?: Record<string, HandbookTriggerSpec>;
  configTarget?: Pick<HandbookEntry, "relativePath" | "rootKind">;
  detected: boolean;
  modInstalled: boolean;
  configPath: string | null;
  config: HandbookConfig;
  entries: HandbookEntry[];
  advancements: string[];
  defaultTarget?: Pick<HandbookEntry, "packName" | "namespace" | "rootKind"> & { baseRelativeDir: string };
}
