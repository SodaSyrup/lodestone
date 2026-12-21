import { resolve } from "node:path";
import type { RunConfig, RunConfigState } from "@lodestone/protocol";
import { validatePakku, validatePrismWorld } from "./cli";
import { dataDir, object, readJson, string, workspaceDataPath, writeJson } from "./local-json";

function pathFor(root: string | null) {
  return root ? workspaceDataPath(root, "run-configs.json") : resolve(dataDir, "run-configs.json");
}

export function loadRunConfigs(root: string | null): RunConfigState {
  const saved = readJson(pathFor(root));
  if (saved !== undefined) return validateState(saved);
  return saveRunConfigs(root, {
    activeId: "prism",
    configs: [
      { id: "prism", name: "Launch Prism Instance", kind: "prism_launch" },
      { id: "reload", name: "Sync Overrides + Reload", kind: "sync_and_reload", reloadScope: "SERVER_DATA" },
      { id: "pakku-fetch", name: "Pakku Fetch", kind: "pakku", pakkuAction: "fetch" },
    ],
  });
}

function argumentsList(value: unknown): string[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > 100 ||
      value.some((arg) => typeof arg !== "string" || arg.length > 4096 || arg.includes("\0"))) {
    throw new Error("Enter valid command arguments.");
  }
  return value;
}

function validateConfig(value: unknown): RunConfig {
  const raw = object(value);
  const { id, kind } = raw;
  const name = string(raw.name);
  if (typeof id !== "string" || !id || id.length > 128 || id.includes("\0") ||
      !name || name.length > 80 || /[\x00-\x1f]/.test(name)) {
    throw new Error("Each configuration needs a valid ID and a name of up to 80 characters.");
  }
  const base = { id, name };
  switch (kind) {
    case "prism_launch": {
      const { instanceDir, syncBeforeLaunch, background } = raw;
      const world = validatePrismWorld(raw.world);
      if (instanceDir !== undefined && (typeof instanceDir !== "string" || !instanceDir.trim() ||
          instanceDir.length > 255 || instanceDir.startsWith("-") || /[\\/\x00-\x1f]/.test(instanceDir))) {
        throw new Error("Enter a valid Prism instance folder name.");
      }
      if (syncBeforeLaunch !== undefined && typeof syncBeforeLaunch !== "boolean") {
        throw new Error("Use a boolean for the sync before launch option.");
      }
      if (background !== undefined && typeof background !== "boolean") {
        throw new Error("Use a boolean for the background launch option.");
      }
      return { ...base, kind, instanceDir, syncBeforeLaunch, world, background };
    }
    case "sync_and_reload": {
      const { reloadScope } = raw;
      if (reloadScope !== undefined && reloadScope !== "SERVER_DATA" && reloadScope !== "CLIENT_ASSETS") {
        throw new Error("Select a valid reload scope.");
      }
      return { ...base, kind, reloadScope };
    }
    case "pakku": {
      const { pakkuAction } = raw;
      if (pakkuAction !== undefined && pakkuAction !== "fetch" && pakkuAction !== "update" && pakkuAction !== "export") {
        throw new Error("Select a valid Pakku action.");
      }
      const pakkuArgs = argumentsList(raw.pakkuArgs);
      validatePakku({ action: pakkuAction ?? "fetch", args: pakkuArgs });
      return { ...base, kind, pakkuAction, pakkuArgs };
    }
    case "rescan":
      return { ...base, kind };
    case "custom_command": {
      const { command, cwd } = raw;
      if (typeof command !== "string" || !command.trim() || command.length > 4096 || command.includes("\0")) {
        throw new Error("Enter an executable name or path.");
      }
      if (cwd !== undefined && cwd !== "pack" && cwd !== "instance") {
        throw new Error("Select a valid working directory.");
      }
      return { ...base, kind, command, cwd, args: argumentsList(raw.args) };
    }
    default:
      throw new Error("Select a valid configuration kind.");
  }
}

function validateState(value: unknown): RunConfigState {
  const { activeId, configs: raw } = object(value);
  if (!Array.isArray(raw) || raw.length > 100) throw new Error("Provide a list of up to 100 configurations.");
  const configs = raw.map(validateConfig);
  const ids = new Set(configs.map(({ id }) => id));
  if (ids.size !== configs.length) throw new Error("Configuration IDs must be unique.");
  if (typeof activeId !== "string" || (configs.length ? !ids.has(activeId) : activeId !== "")) {
    throw new Error("Select an active configuration.");
  }
  return { activeId, configs };
}

export function saveRunConfigs(root: string | null, value: unknown): RunConfigState {
  const state = validateState(value);
  writeJson(pathFor(root), state);
  return state;
}
