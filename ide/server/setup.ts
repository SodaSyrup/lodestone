import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { WorkspaceConfig } from "@lodestone/protocol";
import { detectMinecraftJars, validateMinecraftJar } from "./assets";
import { dataDir, string } from "./local-json";
import { pakkuSummary } from "./pakku";
import { findBridgeJar, findPrismInstance } from "./prism";

const versionPattern = /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,63}$/;
const clientDir = join(dataDir, "client-jars");

export function findClientJar(version: string, prismRoot: string | null) {
  if (!versionPattern.test(version)) return;
  const local = join(clientDir, version + ".jar");
  if (!validateMinecraftJar(local)) return local;
  return detectMinecraftJars(prismRoot).find(j => j.valid && j.version === version)?.path;
}

export function setup(current: WorkspaceConfig, body: Record<string, unknown>) {
  const prismRoot = typeof body.prismRoot === "string" ? string(body.prismRoot) ?? null : current.prismRoot;
  const instance = body.instanceDir ? findPrismInstance(prismRoot, body.instanceDir).instance : undefined;
  const packPath = string(body.packPath) ? resolve(string(body.packPath)!) : null;
  if (!instance && !packPath) throw new Error("Select an instance or a pack folder.");
  if (packPath && !lstatSync(packPath).isDirectory()) throw new Error("Select a pack folder.");
  const pack = pakkuSummary(packPath);
  const version = instance?.minecraftVersion ?? pack.mcVersions?.[0] ?? null;
  const loader = instance ? instance.loader : pack.loader;
  const bridgeAvailable = !!(version && (loader === "neoforge" || loader === "fabric") && findBridgeJar(loader, version));
  const fallback = string(body.minecraftJarPath) ?? current.minecraftJarPath;
  const minecraftJarPath = (version && findClientJar(version, prismRoot)) ||
    (fallback && !validateMinecraftJar(fallback) ? fallback : null);
  const workspace = { ...current, prismRoot, packPath, instancePath: instance?.instancePath ?? null, minecraftJarPath };
  return { workspace, version, loader, pakku: pack.detected, packName: pack.name, bridgeAvailable,
    needsClientJar: minecraftJarPath ? undefined : version ?? "unknown" };
}

async function download(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error("Mojang returned HTTP " + response.status);
  return response;
}

export async function downloadClient(version: unknown) {
  if (typeof version !== "string" || !versionPattern.test(version)) throw new Error("Select a Minecraft version.");
  const manifest = await (await download("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json")).json() as
    { versions: { id: string; url: string }[] };
  const entry = manifest.versions.find(v => v.id === version);
  if (!entry) throw new Error("Mojang has no client for this version.");
  const { downloads } = await (await download(entry.url)).json() as { downloads: { client: { url: string; sha1: string } } };
  const bytes = Buffer.from(await (await download(downloads.client.url)).arrayBuffer());
  if (createHash("sha1").update(bytes).digest("hex") !== downloads.client.sha1) throw new Error("Client checksum failed.");
  mkdirSync(clientDir, { recursive: true });
  const path = join(clientDir, version + ".jar");
  const temp = join(clientDir, crypto.randomUUID() + ".jar");
  try {
    writeFileSync(temp, bytes, { flag: "wx" });
    const error = validateMinecraftJar(temp);
    if (error) throw new Error(error);
    renameSync(temp, path);
  } finally { rmSync(temp, { force: true }); }
  return path;
}
