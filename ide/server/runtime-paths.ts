import { dirname, join, resolve } from "node:path";
import { platformPaths } from "./platform-paths";

export const compiled = /[\\/](?:\$bunfs|~BUN)[\\/]/.test(import.meta.dir);
export const runtimeRoot = compiled ? dirname(process.execPath) : import.meta.dir;
export const webDir = compiled ? join(runtimeRoot, "web") : resolve(runtimeRoot, "../web/dist");
export const bridgeDir = compiled ? join(runtimeRoot, "bridge") : resolve(runtimeRoot, "../../bridge/versions");
export const stateDir = resolve(Bun.env.LODESTONE_DATA_DIR ?? (compiled ? platformPaths.data : join(runtimeRoot, ".data")));
export const dbPath = Bun.env.LODESTONE_DB ?? (compiled ? join(stateDir, "registry.sqlite") : resolve(runtimeRoot, "../../.lodestone/registry.sqlite"));

export function openBrowser(url: string) {
  if (!compiled || Bun.env.LODESTONE_NO_OPEN === "1") return;
  const command = process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler"]
    : [process.platform === "darwin" ? "open" : "xdg-open"];
  try { Bun.spawn([...command, url], { stdout: "ignore", stderr: "ignore" }).unref(); }
  catch { console.warn("Open " + url + " in your browser."); }
}

export async function checkPort(port: number) {
  if (!compiled) return;
  const url = "http://127.0.0.1:" + port;
  try {
    const response = await fetch(url + "/api/status", { signal: AbortSignal.timeout(2000), redirect: "manual" });
    if (response.headers.get("X-Lodestone") === "1") {
      openBrowser(url);
      process.exit(0);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ConnectionRefused" || (error as NodeJS.ErrnoException).code === "ECONNREFUSED") return;
  }
  console.error("Port " + port + " is in use. Set LODESTONE_PORT to a free port.");
  process.exit(1);
}
