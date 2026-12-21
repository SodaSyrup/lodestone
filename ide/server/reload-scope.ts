import type { ReloadScope } from "@lodestone/protocol";

// Paths are relative to the Minecraft instance.
export function classifyReloadScope(path: string): ReloadScope | undefined {
  const segments = path.replaceAll("\\", "/").split("/").filter((part) => part !== ".");
  if (segments[0] === "overrides") segments.shift();
  const [root, folder] = segments;
  if (segments.length === 1 && (root === "pakku.json" || root === "pakku-lock.json")) return "GAME_RESTART";
  if (!root || segments.includes("..") || segments.length < 2) return;

  if (root === "config" && folder === "openloader" && segments[2] === "packs" &&
      segments[4] === "data" && segments[6] === "traveller_entries" && path.endsWith(".json")) return "SERVER_DATA";
  if (root === "config" || root === "mods") return "GAME_RESTART";
  if (root === "resourcepacks") return "CLIENT_ASSETS";
  if (root === "kubejs") {
    if (folder === "data" && isWorldgen(segments[3])) return "WORLD_RESTART";
    if (folder === "startup_scripts") return "GAME_RESTART";
    if (folder === "server_scripts" || folder === "data") return "SERVER_DATA";
    if (folder === "client_scripts" || folder === "assets") return "CLIENT_ASSETS";
  }
  if (root === "datapacks") {
    const dataIndex = segments.indexOf("data", 2);
    const category = dataIndex === -1 ? undefined : segments[dataIndex + 2];
    if (isWorldgen(category)) {
      return "WORLD_RESTART";
    }
    return "SERVER_DATA";
  }
}

function isWorldgen(category?: string) {
  return category !== undefined && ["worldgen", "dimension", "dimension_type", "structure", "structures"].includes(category);
}
