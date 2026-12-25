import { spawn } from "node:child_process";
import { once } from "node:events";
import type { CliActionResult, WorkspaceConfig } from "@lodestone/protocol";
import { detectPrismExecutable, findPrismInstance, installBridgeToInstance, prismFlatpakCommand, prismFlatpakId } from "./prism";

const pakkuActions = {
  add: { command: "add", option: /^(?:-D|--no-deps|--type=(?:mod|resourcepack|datapack|shaderpack))$/, projects: true },
  remove: { command: "rm", option: /^(?:-D|--no-deps|-a|--all)$/, projects: true },
  update: { command: "update", option: /^(?:-a|--all)$/, projects: true },
  fetch: { command: "fetch", option: /^(?:--shelve|-r|--retry(?:=\d{1,2})?)$/, projects: false },
  export: { command: "export", option: /^--no-server$/, projects: false },
};

export type Output = (message: string, stream: "stdout" | "stderr") => void;
const outputLimit = 1024 * 1024;

async function readOutput(stream: ReadableStream<Uint8Array>, name: "stdout" | "stderr", output: Output) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let collected = "";
  let pending = "";
  function append(text: string) {
    collected += text.slice(0, Math.max(0, outputLimit - collected.length));
    const lines = (pending + text).split(/\r\n|\n|\r/);
    pending = lines.pop() ?? "";
    for (const line of lines) if (line) output(line, name);
    if (pending.length > 16384) {
      output(pending, name);
      pending = "";
    }
  }
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    append(decoder.decode(value, { stream: true }));
  }
  append(decoder.decode());
  if (pending) output(pending, name);
  return collected;
}

export function start(argv: string[], cwd: string, output: Output, env?: Record<string, string | undefined>): Promise<CliActionResult> {
  const command = argv.join(" ");
  const process = Bun.spawn(argv, { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  output(command, "stdout");
  return Promise.all([
    process.exited, readOutput(process.stdout, "stdout", output), readOutput(process.stderr, "stderr", output),
  ]).then(([exitCode, stdout, stderr]) => {
    output(`Command exited with code ${exitCode}.`, exitCode === 0 ? "stdout" : "stderr");
    return { command, exitCode, stdout, stderr, ok: exitCode === 0 };
  });
}

export function validatePakku(body: Record<string, unknown>) {
  const { action, args = [] } = body;
  if (typeof action !== "string" || !Object.hasOwn(pakkuActions, action)) throw new Error("Invalid Pakku action.");
  const { command, option, projects } = pakkuActions[action as keyof typeof pakkuActions];
  if (!Array.isArray(args) || args.length > 100 || args.some((arg) =>
    typeof arg !== "string" || arg.length > 300 ||
    !(option.test(arg) || (projects && /^(?:[\w][\w.-]*|https:\/\/(?:modrinth\.com|(?:www\.)?curseforge\.com)\/[\w/.-]+)$/.test(arg) && arg !== "prj")))) {
    throw new Error("Invalid arguments for this Pakku action.");
  }
  return { command, args: args as string[] };
}

export function runPakku(workspace: WorkspaceConfig, body: Record<string, unknown>, output: Output) {
  const { command, args } = validatePakku(body);
  if (!workspace.packPath) throw new Error("Set the pack source folder first.");
  const executable = Bun.which("pakku-mc") ?? Bun.which("pakku");
  if (!executable) throw new Error("Install Pakku and add it to PATH.");
  return start([executable, command, ...args], workspace.packPath, output);
}

export function validatePrismWorld(value: unknown): string | undefined {
  if (value === undefined) return;
  const world = typeof value === "string" ? value.trim() : "";
  if (!world || world === "." || world === ".." || world.startsWith("-") || /[\\/\x00-\x1f]/.test(world) ||
      (typeof value === "string" && value.includes("\0"))) {
    throw new Error("Enter a valid world folder name.");
  }
  return world;
}

export async function launchPrism(workspace: WorkspaceConfig, body: Record<string, unknown>, output: Output) {
  const { instanceDir, background } = body;
  const world = validatePrismWorld(body.world);
  if (background !== undefined && typeof background !== "boolean") {
    throw new Error("Use a boolean for the background launch option.");
  }
  if (typeof instanceDir !== "string" || !instanceDir || instanceDir.startsWith("-") || /[\x00-\x1f]/.test(instanceDir)) {
    throw new Error("Select a valid Prism instance.");
  }
  const { root, instance } = findPrismInstance(workspace.prismRoot, instanceDir);
  if (instance.id.startsWith("-") || /[\x00-\x1f]/.test(instance.id)) {
    throw new Error("Select a valid Prism instance.");
  }
  const executable = workspace.prismExecutable ?? await detectPrismExecutable();
  if (!executable) throw new Error("Install Prism Launcher or set its executable in Prism Manager.");
  if (body.updateBridge !== false && instance.bridgeInstalled && instance.bridgeOutdated) {
    installBridgeToInstance(root, instance.id);
    output("Updated the bridge before launch.", "stdout");
  }
  const command = executable === prismFlatpakCommand ? ["flatpak", "run", prismFlatpakId] : [executable];
  const args = [...command, "--dir", root, "--launch", instance.id];
  if (world) args.push("--world", world);
  const launched = { ok: true, command: args.join(" "), running: true } as const;
  if (background) {
    const child = spawn(args[0], args.slice(1), { cwd: root, detached: true, stdio: "ignore" });
    await once(child, "spawn");
    child.unref();
    output(`Launching Prism instance "${instance.id}"${world ? ` into world "${world}"` : ""} in background...`, "stdout");
    return launched;
  }
  const running = start(args, root, output);
  return Promise.race([running, Bun.sleep(500).then(() => launched)]);
}
