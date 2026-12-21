import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { parse } from "acorn";
import { basename, join } from "node:path";
import type { OverrideSide, KubeJsInsertAction, KubeJsInsertResult, KubeJsLogError, KubeJsRecipeWriteResult, KubeJsReference, KubeJsScriptBucket, KubeJsSummary, WorkspaceConfig } from "@lodestone/protocol";
import { overrideFolders, isWorkspaceDirectory, readWorkspaceFile, separatePack, workspaceFiles, writeWorkspaceFile } from "./files";
import { classifyReloadScope } from "./reload-scope";

const buckets = ["startup_scripts", "server_scripts", "client_scripts"] as const;
const packFolders = [...overrideFolders.map(([folder, side]) => [`${folder}/kubejs`, side] as const), ["kubejs", "common"] as const];
const scriptExtension = /\.[jt]s$/i;
const errorLimit = 50;
const logBlockSize = 64 * 1024;

const templates = {
  recipes: { buckets: ["server_scripts"], content: "ServerEvents.recipes(event => {\n  // Add or remove recipes here.\n})\n" },
  tags: { buckets: ["server_scripts"], content: "ServerEvents.tags('item', event => {\n  // Add or remove item tags here.\n})\n" },
  custom_item: { buckets: ["startup_scripts"], content: "StartupEvents.registry('item', event => {\n  // Register items here.\n})\n" },
  custom_block: { buckets: ["startup_scripts"], content: "StartupEvents.registry('block', event => {\n  // Register blocks here.\n})\n" },
  tooltips: { buckets: ["client_scripts", "server_scripts"], content: "ItemEvents.modifyTooltips(event => {\n  // Add or change item tooltips here.\n})\n" },
  blank: { buckets, content: "// KubeJS script for Minecraft 1.21.1\n" },
};

type RootKind = KubeJsSummary["rootKind"];
type Location = { workspacePath: string; folder: string; side: OverrideSide; kind: RootKind };

function detectRoots(workspace: WorkspaceConfig, rootKind?: RootKind): Location[] {
  const locations: Location[] = [];
  for (const kind of ["pack", "instance"] as const) {
    if (rootKind && kind !== rootKind) continue;
    const path = kind === "pack" ? workspace.packPath : workspace.instancePath;
    if (!path || !lstatSync(path, { throwIfNoEntry: false })) continue;
    const workspacePath = realpathSync(path);
    const roots = (kind === "pack" ? packFolders : [["kubejs", "instance"] as const])
      .filter(([folder]) => isWorkspaceDirectory(workspacePath, folder))
      .map(([folder, side]) => ({ workspacePath, folder, kind, side }));
    locations.push(...roots);
  }
  return locations;
}

function creationFolders(pack: string) {
  const prefix = isWorkspaceDirectory(pack, ".pakku") ? ".pakku/" : "";
  const plain = !prefix && !overrideFolders.some(([folder]) => isWorkspaceDirectory(pack, folder));
  return {
    common: plain ? "kubejs" : `${prefix}overrides/kubejs`,
    client: `${prefix}client-overrides/kubejs`,
    server: `${prefix}server-overrides/kubejs`,
    defaultClient: isWorkspaceDirectory(pack, `${prefix}client-overrides`),
  };
}

function writableRoot(workspace: WorkspaceConfig, bucket: KubeJsScriptBucket, overrideSide?: unknown): Location {
  const path = workspace.packPath ?? workspace.instancePath;
  if (!path) throw new Error("Set a pack or instance folder first.");
  const workspacePath = realpathSync(path);
  if (!workspace.packPath) {
    if (overrideSide !== undefined) throw new Error("Select a pack to use override folders.");
    return { workspacePath, folder: "kubejs", kind: "instance", side: "instance" };
  }
  const folders = creationFolders(workspacePath);
  const side = overrideSide === undefined
    ? bucket === "client_scripts" && folders.defaultClient ? "client" : "common"
    : overrideSide;
  if (side !== "common" && side !== "client" && side !== "server") throw new Error("Select an override folder.");
  return { workspacePath, folder: folders[side], kind: "pack", side };
}

function ensureDirectories(root: string, folder: string) {
  let directory = root;
  for (const part of folder.split("/")) {
    directory = join(directory, part);
    if (!lstatSync(directory, { throwIfNoEntry: false })) mkdirSync(directory);
    if (!lstatSync(directory).isDirectory()) throw new Error("Use regular folders for KubeJS scripts.");
  }
}

function scriptScope(bucket: KubeJsScriptBucket) {
  return classifyReloadScope(`kubejs/${bucket}`)!;
}

export function kubeJsScriptFile(workspace: WorkspaceConfig, path: unknown, rootKind: unknown) {
  if (typeof path !== "string") throw new Error("Open a KubeJS script file.");
  const root = rootKind === "pack" || rootKind === "instance"
    ? detectRoots(workspace, rootKind).find((root) => path.startsWith(`${root.folder}/`))
    : undefined;
  if (!root) {
    throw new Error("Open a script from the current KubeJS folder.");
  }
  const relativePath = path.slice(root.folder.length + 1);
  const bucket = buckets.find((value) => relativePath.startsWith(`${value}/`));
  if (!bucket || !scriptExtension.test(relativePath)) throw new Error("Open a KubeJS script file.");
  return { ...root, reloadScope: scriptScope(bucket), instanceRelativePath: `kubejs/${relativePath}` };
}

function scriptFilename(name: unknown) {
  if (typeof name !== "string") throw new Error("Enter a script filename.");
  const cleanName = name.trim().replace(/\.js$/i, "");
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,119}$/.test(cleanName) || cleanName.includes("..") || cleanName.endsWith(".") ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(cleanName)) {
    throw new Error("Use a filename with letters, numbers, underscores, hyphens, or periods.");
  }
  return `${cleanName}.js`;
}

export function createKubeJsScript(workspace: WorkspaceConfig, { bucket, name, template, overrideSide }: Record<string, unknown>) {
  const scriptBucket = buckets.find((value) => value === bucket);
  if (!scriptBucket) throw new Error("Select a KubeJS script folder.");
  const filename = scriptFilename(name);
  if (typeof template !== "string" || !Object.hasOwn(templates, template)) throw new Error("Select a script template.");
  const starter = templates[template as keyof typeof templates];
  if (!(starter.buckets as readonly string[]).includes(scriptBucket)) throw new Error("Select a template for this script folder.");
  const root = writableRoot(workspace, scriptBucket, overrideSide);
  const directory = `${root.folder}/${scriptBucket}`;
  ensureDirectories(root.workspacePath, directory);
  const relativePath = `${directory}/${filename}`;
  const path = join(root.workspacePath, relativePath);
  writeFileSync(path, starter.content, { flag: "wx" });
  return { path, relativePath, root: root.kind };
}

function* readLog(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const { size, mtimeMs } = fstatSync(fd);
    let remainder = Buffer.alloc(0);
    for (let end = size; end > 0;) {
      const start = Math.max(0, end - logBlockSize);
      const block = Buffer.alloc(end - start);
      const length = readSync(fd, block, 0, block.length, start);
      const buffer = Buffer.concat([block.subarray(0, length), remainder]);
      let lineEnd = buffer.length;
      for (let index = buffer.lastIndexOf(10); index >= 0; index = index ? buffer.lastIndexOf(10, index - 1) : -1) {
        yield { row: buffer.toString("utf8", index + 1, lineEnd), mtimeMs };
        lineEnd = index;
      }
      remainder = buffer.subarray(0, lineEnd);
      end = start;
    }
    if (remainder.length) yield { row: remainder.toString("utf8"), mtimeMs };
  } finally {
    closeSync(fd);
  }
}

function logErrors(instancePath: string | null): KubeJsLogError[] {
  if (!instancePath || !isWorkspaceDirectory(instancePath, "logs/kubejs")) return [];
  const matches: { error: KubeJsLogError; time: number }[] = [];
  for (const bucket of buckets) {
    const path = join(instancePath, "logs/kubejs", bucket.replace("_scripts", ".log"));
    let count = 0;
    for (const { row, mtimeMs } of readLog(path)) {
      const match = /\[ERROR\]\s*(.*)|\b(?:[\w.]*Error):\s*(.*)/i.exec(row);
      if (!match) continue;
      const message = (match[1] ?? match[2]).trim();
      const location = /([\w./\\-]+\.[jt]s)(?:(?::|#)(\d+)|\s+line\s+(\d+))?/i.exec(row);
      const date = new Date(mtimeMs);
      const clock = /\b(\d{2}):(\d{2}):(\d{2})(?:[.,](\d{3}))?\b/.exec(row.slice(0, match.index));
      const time = clock
        ? new Date(date).setHours(Number(clock[1]), Number(clock[2]), Number(clock[3]), Number(clock[4] ?? 0))
        : mtimeMs;
      matches.push({ time, error: {
        bucket, message, file: location?.[1], line: Number(location?.[2] ?? location?.[3]) || undefined,
      } });
      if (++count === errorLimit) break;
    }
  }
  return matches.sort((a, b) => b.time - a.time).slice(0, errorLimit).map(({ error }) => error);
}

function listScripts(root: Location) {
  const scripts: KubeJsSummary["scripts"] = [];
  for (const bucket of buckets) {
    const folder = `${root.folder}/${bucket}`;
    if (!isWorkspaceDirectory(root.workspacePath, folder)) continue;
    const paths = [...workspaceFiles(root.workspacePath, folder)].filter((path) => scriptExtension.test(path)).sort();
    for (const relativePath of paths) {
      const path = join(root.workspacePath, relativePath);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat?.isFile()) scripts.push({
        path, relativePath, name: basename(path), bucket, reloadScope: scriptScope(bucket), root: root.kind, overrideSide: root.side, sizeBytes: stat.size,
      });
    }
  }
  return scripts;
}

export function kubeJsSummary(workspace: WorkspaceConfig): KubeJsSummary {
  const roots = detectRoots(workspace);
  const [root] = roots;
  const scripts = roots.flatMap(listScripts);
  const kind = workspace.packPath ? "pack" : "instance";
  const folders = workspace.packPath ? creationFolders(workspace.packPath) : undefined;
  const recipeTarget = workspace.packPath || workspace.instancePath
    ? { root: kind, folder: folders?.common ?? "kubejs" } as const : undefined;
  const detectedRoots = roots.map(({ folder, side, kind }) => ({ folder, side, rootKind: kind }));
  return { detectedRoots, creationFolders: folders, recipeTarget, detected: !!root, rootPath: root ? join(root.workspacePath, root.folder) : null,
    rootKind: root?.kind ?? (workspace.packPath ? "pack" : "instance"), scripts, errors: logErrors(workspace.instancePath) };
}

function validId(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= 256 && !/[\0\r\n\u2028\u2029]/.test(value);
}

export function findKubeJsReferences(workspace: WorkspaceConfig, id: string): KubeJsReference[] {
  if (!validId(id)) return [];
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const token = "[\\w:./#-]";
  const pattern = new RegExp(`(["'])#?${escaped}\\1|(?<!${token})${escaped}(?!${token})`);
  const references: KubeJsReference[] = [];
  for (const root of detectRoots(workspace)) {
    const fileWorkspace = { ...workspace, packPath: root.workspacePath };
    for (const { relativePath, bucket } of listScripts(root)) {
      let content: string;
      try {
        ({ content } = readWorkspaceFile(fileWorkspace, relativePath));
      } catch {
        continue;
      }
      const lines = content.split(/\r\n|\n|\r/);
      for (const [index, line] of lines.entries()) {
        if (!pattern.test(line)) continue;
        references.push({ relativePath, root: root.kind, overrideSide: root.side, bucket, line: index + 1, preview: line.trim().slice(0, 140) });
        if (references.length === 50) return references;
      }
    }
  }
  return references;
}

const recipeHandler = { file: "server_scripts/recipes.js", receiver: "ServerEvents", method: "recipes" };
const tagHandler = { file: "server_scripts/tags.js", receiver: "ServerEvents", method: "tags", argument: "item" };
const handlers = {
  remove_recipe: recipeHandler,
  remove_output: recipeHandler,
  add_tooltip: { file: "client_scripts/tooltips.js", receiver: "ItemEvents", method: "modifyTooltips" },
  add_tag: tagHandler,
  remove_tag: tagHandler,
} satisfies Record<KubeJsInsertAction, { file: string; receiver: string; method: string; argument?: string }>;

function quote(value: string) {
  const escaped = JSON.stringify(value).slice(1, -1).replace(/['\u2028\u2029]/g, (char) =>
    char === "'" ? "\\'" : char === "\u2028" ? "\\u2028" : "\\u2029");
  return `'${escaped}'`;
}

function handlerBlock(content: string, handler: { receiver: string; method: string; argument?: string }) {
  try {
    for (const node of parse(content, { ecmaVersion: "latest", sourceType: "module" }).body) {
      if (node.type !== "ExpressionStatement" || node.expression.type !== "CallExpression") continue;
      const { callee, arguments: args } = node.expression;
      if (callee.type !== "MemberExpression" || callee.computed ||
          callee.object.type !== "Identifier" || callee.object.name !== handler.receiver ||
          callee.property.type !== "Identifier" || callee.property.name !== handler.method) continue;
      if (handler.argument && (args[0]?.type !== "Literal" || args[0].value !== handler.argument)) continue;
      const callback = args[handler.argument ? 1 : 0];
      if ((callback?.type === "ArrowFunctionExpression" || callback?.type === "FunctionExpression") &&
          callback.body.type === "BlockStatement" && callback.params[0]?.type === "Identifier") {
        return { close: callback.body.end - 1, parameter: callback.params[0].name };
      }
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

export function insertKubeJsSnippet(workspace: WorkspaceConfig, { action, id, tagId, tooltip }: Record<string, unknown>): KubeJsInsertResult {
  if (typeof action !== "string" || !Object.hasOwn(handlers, action)) throw new Error("Select a KubeJS action.");
  if (!validId(id)) throw new Error("Enter a valid ID of up to 256 characters.");
  const item = quote(id);
  let statement: string;
  switch (action) {
    case "remove_recipe": statement = `remove({ id: ${item} })`; break;
    case "remove_output": statement = `remove({ output: ${item} })`; break;
    case "add_tooltip":
      if (tooltip !== undefined && typeof tooltip !== "string") throw new Error("Enter tooltip text.");
      statement = `add(${item}, Text.gray(${quote(tooltip || "Custom tooltip")}))`;
      break;
    case "add_tag":
    case "remove_tag":
      if (!validId(tagId)) throw new Error("Enter a valid tag ID of up to 256 characters.");
      statement = `${action === "add_tag" ? "add" : "remove"}(${quote(tagId)}, ${item})`;
      break;
    default: throw new Error("Select a KubeJS action.");
  }

  const root = writableRoot(workspace, action === "add_tooltip" ? "client_scripts" : "server_scripts");
  const handler = handlers[action];
  return writeHandlerStatements(workspace, root, handler.file, handler, [`event.${statement}`]);
}

export function writeKubeJsRecipeStatements(
  workspace: WorkspaceConfig, { scriptName = "recipes.js", relativePath, root: kind, statements }: Record<string, unknown>,
): KubeJsRecipeWriteResult {
  if (!Array.isArray(statements) || !statements.length || statements.length > 20 ||
      statements.some((statement) => typeof statement !== "string" || !statement.trim() || statement.includes("\0"))) {
    throw new Error("Enter 1 to 20 recipe statements without NUL bytes.");
  }
  if (relativePath !== undefined || kind !== undefined) {
    const root = kubeJsScriptFile(workspace, relativePath, kind);
    if (typeof relativePath !== "string" || !root.instanceRelativePath.startsWith("kubejs/server_scripts/")) {
      throw new Error("Select an existing server script.");
    }
    // Validate all path components before creating directories or writing.
    readWorkspaceFile({ ...workspace, packPath: root.workspacePath }, relativePath);
    return writeHandlerStatements(workspace, root, relativePath.slice(root.folder.length + 1), recipeHandler, statements);
  }
  const file = `server_scripts/${scriptFilename(scriptName)}`;
  const existing = detectRoots(workspace).find(({ workspacePath, folder }) =>
    isWorkspaceDirectory(workspacePath, `${folder}/server_scripts`) &&
    lstatSync(join(workspacePath, folder, file), { throwIfNoEntry: false }));
  const root = existing ?? writableRoot(workspace, "server_scripts");
  return writeHandlerStatements(workspace, root, file, recipeHandler, statements);
}

function writeHandlerStatements(workspace: WorkspaceConfig, root: Location, file: string,
  handler: { receiver: string; method: string; argument?: string }, statements: string[],
): KubeJsInsertResult {
  const relativePath = `${root.folder}/${file}`;
  ensureDirectories(root.workspacePath, relativePath.slice(0, relativePath.lastIndexOf("/")));
  const path = join(root.workspacePath, relativePath);
  const created = !lstatSync(path, { throwIfNoEntry: false });
  const fileWorkspace = { ...workspace, packPath: root.workspacePath };
  const content = created ? "" : readWorkspaceFile(fileWorkspace, relativePath).content;
  let reloadError: string | undefined;
  if (handler === recipeHandler && root.kind === "pack" && root.side !== "server" && separatePack(workspace)) {
    const instanceFile = `kubejs/${file}`;
    try {
      const current = readWorkspaceFile({ ...workspace, packPath: null }, instanceFile);
      if (current.content !== content) {
        reloadError = "The instance script differs from the pack script. Review both files before syncing.";
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const separator = content.match(/\r\n|\n|\r/)?.[0] ?? "\n";
  const block = handlerBlock(content, handler);
  const format = (parameter: string, indent: string) => statements.map((statement) =>
    indent + statement.trim().replace(/^event\./, `${parameter}.`).replace(/\r\n|\r|\n/g, separator),
  ).join(separator) + separator;
  let before: string;
  let inserted: string;
  let after = "";
  if (block) {
    const prefix = content.slice(0, block.close);
    const closeIndent = /[^\S\r\n]*$/.exec(prefix)![0];
    const end = block.close - closeIndent.length;
    const ownLine = end === 0 || /[\r\n]$/.test(content.slice(0, end));
    before = ownLine ? content.slice(0, end) : prefix + separator;
    inserted = format(block.parameter, `${ownLine ? closeIndent : ""}  `);
    after = content.slice(ownLine ? end : block.close);
  } else {
    const argument = handler.argument ? `${quote(handler.argument)}, ` : "";
    const head = `${handler.receiver}.${handler.method}(${argument}event => {`;
    before = content ? content + (/[\r\n]$/.test(content) ? separator : separator.repeat(2)) : "";
    before += head + separator;
    inserted = `${format("event", "  ")}})${separator}`;
  }
  const next = before + inserted + after;
  if (created) writeFileSync(path, next, { flag: "wx" });
  else writeWorkspaceFile(fileWorkspace, relativePath, next, content, root.workspacePath);
  return { relativePath, root: root.kind, ...(reloadError && { reloadError, reloaded: false }), line: before.split(/\r\n|\r|\n/).length, created };
}
