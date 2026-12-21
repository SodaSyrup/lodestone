import type { ModUpdateEntry, PlatformProjectDetails, PlatformSearchHit, PlatformUpdatesResponse } from "@lodestone/protocol";
import { modrinthProjectUrl, readPakkuPack } from "./pakku";

const modrinth = "https://api.modrinth.com/v2";
const curseforge = "https://api.curseforge.com/v1";
const userAgent = "SodaSyrup/Lodestone (https://github.com/SodaSyrup/lodestone)";
const cacheLifetime = 10 * 60 * 1000;
const curseforgeLoaders: Record<string, number> = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };

async function platformJson<T>(url: string, platform: string, options?: RequestInit): Promise<T> {
  const response = await platformFetch(url, options);
  if (!response.ok) throw new Error(`${platform} returned HTTP ${response.status}.`);
  return response.json() as Promise<T>;
}

function platformFetch(url: string, options?: RequestInit) {
  const headers = new Headers(options?.headers);
  headers.set("User-Agent", userAgent);
  headers.set("Accept", "application/json");
  return fetch(url, { ...options, headers, signal: AbortSignal.timeout(15_000), redirect: "error" });
}

type ModrinthVersion = {
  id: string;
  version_number: string;
  version_type: ModUpdateEntry["releaseType"];
  date_published: string;
  changelog?: string;
  files: { primary: boolean; filename: string; hashes: { sha512?: string } }[];
};

type CurseForgeFile = {
  id: number;
  isAvailable: boolean;
  displayName: string;
  fileName: string;
  fileDate: string;
  releaseType: number;
};

type Pack = ReturnType<typeof readPakkuPack>;
const cache = new Map<string, {
  signature: string;
  pending?: Promise<PlatformUpdatesResponse>;
  result?: PlatformUpdatesResponse;
}>();

function packSignature(pack: Pack) {
  return JSON.stringify([pack.minecraftVersion, pack.loader, pack.projects, [...pack.platformFiles]]);
}

export function cachedPlatformUpdates(packPath: string | null) {
  if (!packPath) return null;
  const entry = cache.get(packPath);
  return entry?.result && entry.signature === packSignature(readPakkuPack(packPath)) ? entry.result : null;
}

export async function checkPlatformUpdates(packPath: string | null, force = false): Promise<PlatformUpdatesResponse> {
  if (!packPath) throw new Error("Set the pack source folder first.");
  const pack = readPakkuPack(packPath);
  if (!pack.hasLockfile) throw new Error("The pack source folder must contain pakku-lock.json.");

  const signature = packSignature(pack);
  const previous = cache.get(packPath);
  const matching = previous?.signature === signature ? previous : undefined;
  if (matching?.pending) return matching.pending;
  if (!force && matching?.result && Date.now() - Date.parse(matching.result.checkedAt) < cacheLifetime) {
    return matching.result;
  }

  const entry: NonNullable<typeof previous> = { signature, result: matching?.result };
  cache.set(packPath, entry);
  entry.pending = fetchPlatformUpdates(pack);
  try {
    entry.result = await entry.pending;
    return entry.result;
  } finally {
    entry.pending = undefined;
    if (!entry.result && cache.get(packPath) === entry) cache.delete(packPath);
  }
}

function updateStatus(same: boolean, updateStrategy?: string): ModUpdateEntry["status"] {
  if (same) return "up_to_date";
  return updateStrategy === "NONE" ? "pinned" : "update_available";
}

async function fetchPlatformUpdates(pack: Pack): Promise<PlatformUpdatesResponse> {
  const mcVersion = pack.minecraftVersion ?? "";
  const loader = pack.loader ?? "";
  const apiKey = process.env.CURSEFORGE_API_KEY?.trim();
  const hashes = [...new Set([...pack.platformFiles.values()].flatMap((files) =>
    files.flatMap((file) => file.platform === "modrinth" && file.sha512 ? [file.sha512] : [])))];
  const versions = new Map<string, ModrinthVersion>();
  if (mcVersion) {
    for (let offset = 0; offset < hashes.length; offset += 150) {
      const result = await platformJson<Record<string, ModrinthVersion>>(`${modrinth}/version_files/update`, "Modrinth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hashes: hashes.slice(offset, offset + 150), algorithm: "sha512",
          loaders: loader ? [loader] : [], game_versions: [mcVersion] }),
      });
      for (const [hash, version] of Object.entries(result)) versions.set(hash, version);
    }
  }

  const entries = new Map<string, ModUpdateEntry>();
  const curseforgeChecks: (() => Promise<void>)[] = [];
  for (const project of pack.projects) {
    const files = pack.platformFiles.get(project.id) ?? [];
    const selectFile = (platform: ModUpdateEntry["platform"]) => {
      const candidates = files.filter((file) => file.platform === platform);
      return candidates.find((file) =>
        (!mcVersion || !file.mcVersions.length || file.mcVersions.includes(mcVersion))
        && (!loader || !file.loaders.length || file.loaders.includes(loader))) ?? candidates[0];
    };
    const modrinthFile = selectFile("modrinth");
    const curseforgeFile = selectFile("curseforge");
    const platform = modrinthFile || (!curseforgeFile && (project.modrinthId || project.modrinthSlug))
      ? "modrinth" : "curseforge";
    const file = platform === "modrinth" ? modrinthFile : curseforgeFile;
    const entry: ModUpdateEntry = {
      projectId: project.id, platform, status: file ? "unknown" : "unsupported",
      currentFile: file?.name ?? project.fileName,
      projectUrl: platform === "modrinth" ? project.modrinthUrl : project.curseforgeUrl,
    };
    entries.set(project.id, entry);

    if (platform === "modrinth" && file?.sha512) {
      const latest = versions.get(file.sha512);
      if (!latest) continue;
      const primary = latest.files.find((candidate) => candidate.primary) ?? latest.files[0];
      const same = latest.id === file.id || primary?.hashes.sha512?.toLowerCase() === file.sha512;
      Object.assign(entry, {
        status: updateStatus(same, project.updateStrategy),
        latestVersionNumber: latest.version_number, latestFileName: primary?.filename,
        releaseType: latest.version_type, datePublished: latest.date_published, changelog: latest.changelog,
      } satisfies Partial<ModUpdateEntry>);
    } else if (platform === "curseforge" && apiKey && mcVersion && project.curseforgeId && file?.id) {
      const modId = project.curseforgeId;
      curseforgeChecks.push(async () => {
        const params = new URLSearchParams({ gameVersion: mcVersion, pageSize: "50" });
        if (loader && project.type === "MOD") params.set("modLoaderType", String(curseforgeLoaders[loader]));
        const { data } = await platformJson<{ data: CurseForgeFile[] }>(
          `${curseforge}/mods/${encodeURIComponent(modId)}/files?${params}`, "CurseForge",
          { headers: { "x-api-key": apiKey } },
        );
        const latest = data.filter((candidate) => candidate.isAvailable)
          .sort((a, b) => Date.parse(b.fileDate) - Date.parse(a.fileDate) || b.id - a.id)[0];
        if (!latest) return;
        Object.assign(entry, {
          status: updateStatus(String(latest.id) === file.id, project.updateStrategy),
          latestVersionNumber: latest.displayName, latestFileName: latest.fileName,
          releaseType: ([undefined, "release", "beta", "alpha"] as const)[latest.releaseType],
          datePublished: latest.fileDate,
        } satisfies Partial<ModUpdateEntry>);
      });
    }
  }
  for (let offset = 0; offset < curseforgeChecks.length; offset += 6) {
    await Promise.all(curseforgeChecks.slice(offset, offset + 6).map((check) => check()));
  }

  const values = [...entries.values()];
  return { checkedAt: new Date().toISOString(), mcVersion, loader, curseforgeConfigured: !!apiKey,
    updateCount: values.filter(({ status }) => status === "update_available").length,
    pinnedCount: values.filter(({ status }) => status === "pinned").length,
    entries: Object.fromEntries(entries) };
}

type ModrinthHit = {
  project_id: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  downloads: number;
  icon_url?: string;
  categories: string[];
};

export async function searchModrinth(query: string, mcVersion?: string, loader?: string, limit = 12): Promise<PlatformSearchHit[]> {
  const term = query.trim();
  if (!term) return [];
  const facets = [["project_type:mod"]];
  if (mcVersion) facets.push([`versions:${mcVersion}`]);
  if (loader) facets.push([`categories:${loader}`]);
  const params = new URLSearchParams({ query: term, limit: String(limit), facets: JSON.stringify(facets) });
  const result = await platformJson<{ hits: ModrinthHit[] }>(`${modrinth}/search?${params}`, "Modrinth");
  return result.hits.map((hit) => ({
    platform: "modrinth", id: hit.project_id, slug: hit.slug, title: hit.title,
    description: hit.description, author: hit.author, downloads: hit.downloads,
    iconUrl: hit.icon_url?.startsWith("https://") ? hit.icon_url : undefined,
    projectUrl: modrinthProjectUrl(hit.slug), categories: hit.categories,
  }));
}

type ModrinthProject = {
  id: string;
  slug: string;
  title: string;
  description: string;
  icon_url?: string | null;
  downloads: number;
  followers: number;
  categories: string[];
  license?: { id: string };
  client_side?: string;
  server_side?: string;
  source_url?: string | null;
  issues_url?: string | null;
  wiki_url?: string | null;
  project_type: string;
};

const projectCacheLifetime = 30 * 60 * 1000;
const projectCache = new Map<string, { expires: number; details?: PlatformProjectDetails }>();

function webUrl(value?: string | null) {
  return value && /^https?:\/\//i.test(value) ? value : undefined;
}

function cacheModrinthProject(project: ModrinthProject) {
  const details: PlatformProjectDetails = {
    id: project.id, slug: project.slug, title: project.title, description: project.description,
    iconUrl: project.icon_url?.startsWith("https://") ? project.icon_url : undefined,
    downloads: project.downloads, followers: project.followers, categories: project.categories,
    license: project.license?.id, clientSide: project.client_side, serverSide: project.server_side,
    sourceUrl: webUrl(project.source_url), issuesUrl: webUrl(project.issues_url), wikiUrl: webUrl(project.wiki_url),
    projectUrl: `https://modrinth.com/${encodeURIComponent(project.project_type)}/${encodeURIComponent(project.slug)}`,
  };
  const entry = { expires: Date.now() + projectCacheLifetime, details };
  projectCache.set(details.id, entry);
  projectCache.set(details.slug, entry);
  return entry;
}

function cachedModrinthProject(id: string) {
  const entry = projectCache.get(id);
  if (entry && entry.expires > Date.now()) return entry;
  projectCache.delete(id);
}

export async function getModrinthProject(idOrSlug: string) {
  const cached = cachedModrinthProject(idOrSlug);
  if (cached) return cached.details;
  const response = await platformFetch(`${modrinth}/project/${encodeURIComponent(idOrSlug)}`);
  if (response.status === 404) {
    projectCache.set(idOrSlug, { expires: Date.now() + projectCacheLifetime });
    return;
  }
  if (!response.ok) throw new Error(`Modrinth returned HTTP ${response.status}.`);
  const entry = cacheModrinthProject(await response.json() as ModrinthProject);
  projectCache.set(idOrSlug, entry);
  return entry.details;
}

export async function getModrinthIcons(ids: string[]) {
  const keys = [...new Set(ids)];
  const missing = keys.filter((id) => !cachedModrinthProject(id));
  for (let offset = 0; offset < missing.length; offset += 100) {
    const batch = missing.slice(offset, offset + 100);
    const params = new URLSearchParams({ ids: JSON.stringify(batch) });
    const projects = await platformJson<ModrinthProject[]>(`${modrinth}/projects?${params}`, "Modrinth");
    for (const project of projects) cacheModrinthProject(project);
    for (const id of batch) {
      if (!cachedModrinthProject(id)) projectCache.set(id, { expires: Date.now() + projectCacheLifetime });
    }
  }

  const icons = new Map<string, string>();
  for (const key of keys) {
    const details = cachedModrinthProject(key)?.details;
    if (!details?.iconUrl) continue;
    for (const alias of [key, details.id, details.slug]) icons.set(alias, details.iconUrl);
  }
  return Object.fromEntries(icons);
}
