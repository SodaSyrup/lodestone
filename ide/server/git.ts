import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { GitDiffResult, GitFileChange, GitStatusSummary, WorkspaceConfig } from "@lodestone/protocol";
import { start, type Output } from "./cli";
import { workspaceRoot } from "./files";

const previewLimit = 100 * 1024;
const env: Record<string, string | undefined> = { ...Bun.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" };
for (const name of [
  "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE", "GIT_PREFIX", "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS", "GIT_LITERAL_PATHSPECS",
]) delete env[name];

async function git(cwd: string, args: string[], output?: Output) {
  const argv = ["git", "--no-pager", "--literal-pathspecs", ...args];
  if (output) return start(argv, cwd, output, env);
  const process = Bun.spawn(argv, { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([
    process.exited, new Response(process.stdout).text(), new Response(process.stderr).text(),
  ]);
  return { ok: exitCode === 0, stdout, stderr };
}

async function run(cwd: string, args: string[], output?: Output) {
  const result = await git(cwd, args, output);
  if (!result.ok) throw new Error(result.stderr.trim() || result.stdout.trim() || "The Git command failed.");
  return result.stdout;
}

async function repositoryPrefix(root: string) {
  const folder = await stat(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
  });
  if (!folder?.isDirectory()) return null;
  const result = await git(root, ["rev-parse", "--is-inside-work-tree", "--show-prefix"]);
  if (!result.ok) {
    if (result.stderr.includes("not a git repository")) return null;
    throw new Error(result.stderr.trim() || "Could not read the Git repository.");
  }
  return result.stdout.startsWith("true\n") ? result.stdout.slice(5, -1) : null;
}

function readBranch(header: string) {
  const info = header.slice(3);
  const unborn = /^(?:No commits yet on|Initial commit on) (.+)$/.exec(info);
  if (unborn) return { branch: unborn[1], upstream: null, ahead: 0, behind: 0 };
  if (info === "HEAD (no branch)") return { branch: null, upstream: null, ahead: 0, behind: 0 };
  const [branch, tracking] = info.split("...");
  const [upstream, divergence] = tracking?.split(" [") ?? [];
  return {
    branch: branch || null,
    upstream: upstream ?? null,
    ahead: Number(divergence?.match(/ahead (\d+)/)?.[1] ?? 0),
    behind: Number(divergence?.match(/behind (\d+)/)?.[1] ?? 0),
  };
}

async function headExists(root: string) {
  return (await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"])).ok;
}

export async function gitStatus(workspace: WorkspaceConfig): Promise<GitStatusSummary> {
  const root = workspaceRoot(workspace);
  const empty = { workspaceRoot: root, isRepo: false, branch: null, upstream: null,
    ahead: 0, behind: 0, branches: [], files: [], commits: [] };
  if (!root) return empty;
  const prefix = await repositoryPrefix(root);
  if (prefix === null) return empty;
  const [status, branches, hasHead] = await Promise.all([
    run(root, ["status", "--porcelain=v1", "-b", "-z", "--untracked-files=all", "--no-renames", "--", "."]),
    run(root, ["branch", "--format=%(refname:short)"]),
    headExists(root),
  ]);
  const [header, ...entries] = status.split("\0");
  const files = new Map<string, GitFileChange>();
  for (const entry of entries) {
    if (!entry) continue;
    const [indexStatus, workTreeStatus] = entry;
    const path = entry.slice(3 + prefix.length);
    const previous = files.get(path);
    if (indexStatus === "?" && previous) {
      previous.untracked = true;
      continue;
    }
    const untracked = indexStatus === "?";
    files.set(path, { path, indexStatus, workTreeStatus,
      staged: !untracked && indexStatus !== " ", unstaged: !untracked && workTreeStatus !== " ",
      untracked: untracked || !!previous?.untracked });
  }
  const history = hasHead
    ? await run(root, ["log", "-n", "20", "--no-decorate", "-z", "--pretty=format:%H%x00%h%x00%s%x00%an%x00%aI"])
    : "";
  const fields = history.split("\0");
  const commits = [];
  for (let i = 0; i + 4 < fields.length; i += 5) {
    const [hash, shortHash, subject, author, date] = fields.slice(i, i + 5);
    commits.push({ hash, shortHash, subject, author, date });
  }
  return { ...empty, ...readBranch(header), isRepo: true, files: [...files.values()], branches: branches.split("\n").filter(Boolean), commits };
}

function filePath(value: unknown) {
  if (typeof value !== "string" || !value || isAbsolute(value) || /[\0\\]/.test(value) ||
      /^[a-z]:/i.test(value) || value.split("/").some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git")) {
    throw new Error("Enter a relative file path inside the workspace.");
  }
  return value;
}

function selectedPaths({ all, paths }: Record<string, unknown>) {
  if (all === true) return ["."];
  if (!Array.isArray(paths) || paths.length === 0) throw new Error("Select at least one file.");
  return paths.map(filePath);
}

async function untrackedDiff(root: string, path: string) {
  const target = resolve(root, path);
  const parent = await realpath(dirname(target));
  const folder = relative(await realpath(root), parent);
  if (folder === ".." || folder.startsWith(".." + sep) || isAbsolute(folder)) {
    throw new Error("Enter a relative file path inside the workspace.");
  }
  const header = `--- /dev/null\n+++ b/${path.replace(/[\r\n]/g, " ")}\n`;
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ELOOP") return "symlink";
    if (error.code !== "ENOENT") throw error;
  });
  if (file === "symlink") return header + "Symbolic link preview unavailable.";
  if (!file) return "";
  try {
    if (!(await file.stat()).isFile()) return header + "File preview unavailable.";
    const buffer = Buffer.alloc(previewLimit + 1);
    let read = 0;
    while (read < buffer.length) {
      const { bytesRead } = await file.read(buffer, read, buffer.length - read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    const truncated = read > previewLimit;
    const bytes = buffer.subarray(0, Math.min(read, previewLimit));
    if (bytes.includes(0)) return header + "Binary file added.";
    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: truncated });
    } catch {
      return header + "Binary file added.";
    }
    if (!content) return header + "Empty file added.";
    const lines = content.split("\n");
    if (lines.at(-1) === "") lines.pop();
    return header + `@@ -0,0 +1,${lines.length} @@\n` + lines.map((line) => "+" + line).join("\n") +
      (truncated ? "\nPreview limited to 100 KB." : content.endsWith("\n") ? "" : "\n\\ No newline at end of file");
  } finally {
    await file.close();
  }
}

async function requireRepository(workspace: WorkspaceConfig) {
  const root = workspaceRoot(workspace);
  if (!root) throw new Error("Set a workspace path first.");
  if (await repositoryPrefix(root) === null) throw new Error("Initialize a Git repository first.");
  return root;
}

export async function validateBranchName(branch: unknown): Promise<string> {
  if (typeof branch !== "string" || !/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(branch) ||
      !(await git(import.meta.dir, ["check-ref-format", "--branch", branch])).ok) {
    throw new Error("Enter a valid branch name.");
  }
  return branch;
}

async function branchExists(root: string, branch: string) {
  return (await git(root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).ok;
}

export class GitBranchExists extends Error {}

export async function checkoutGitBranch(workspace: WorkspaceConfig, body: { branch?: unknown; create?: unknown }) {
  const branch = await validateBranchName(body.branch);
  const root = await requireRepository(workspace);
  if (body.create === true) {
    const conflict = () => new GitBranchExists(`Git branch "${branch}" already exists.`);
    if (await branchExists(root, branch)) throw conflict();
    try {
      await run(root, ["checkout", "-b", branch, "--"]);
    } catch (error) {
      if (await branchExists(root, branch)) throw conflict();
      throw error;
    }
  } else {
    if (!(await branchExists(root, branch))) throw new Error("Select an existing local branch.");
    await run(root, ["checkout", branch, "--"]);
  }
}

export async function gitDiff(workspace: WorkspaceConfig, query: URLSearchParams): Promise<GitDiffResult> {
  const path = filePath(query.get("path"));
  const value = query.get("staged");
  if (value !== null && value !== "true" && value !== "false") throw new Error("Invalid staged option.");
  const staged = value === "true";
  const root = await requireRepository(workspace);
  let diff = await run(root, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames",
    ...(staged ? ["--cached"] : []), "--", path]);
  if (!diff && !staged) {
    const untracked = await run(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", path]);
    if (untracked.split("\0").includes(path)) diff = await untrackedDiff(root, path);
  }
  return { path, staged, diff };
}

let pendingOperation: Promise<unknown> = Promise.resolve();

export function queueGitOperation<T>(run: () => Promise<T>) {
  const operation = pendingOperation.then(run);
  pendingOperation = operation.catch(() => undefined);
  return operation;
}

export function gitAction(workspace: WorkspaceConfig, action: string, body: Record<string, unknown>, output: Output) {
  return queueGitOperation(() => mutate(workspace, action, body, output));
}

async function mutate(workspace: WorkspaceConfig, action: string, body: Record<string, unknown>, output: Output) {
  if (action === "init") {
    const root = workspaceRoot(workspace);
    if (!root) throw new Error("Set a workspace path first.");
    if (!(await stat(root)).isDirectory()) throw new Error("Select a workspace folder.");
    if (await repositoryPrefix(root) === null) await run(root, ["init", "-b", "main"]);
    return gitStatus(workspace);
  }

  const root = await requireRepository(workspace);
  switch (action) {
    case "stage":
      await run(root, ["add", ...(body.all === true ? ["-A"] : []), "--", ...selectedPaths(body)]);
      break;
    case "unstage": {
      const paths = selectedPaths(body);
      if (await headExists(root)) await run(root, ["reset", "HEAD", "--", ...paths]);
      else await run(root, ["rm", "-r", "-f", "--cached", "--ignore-unmatch", "--", ...paths]);
      break;
    }
    case "discard": {
      const path = filePath(body.path);
      const tracked = await run(root, ["ls-files", "-z", "--", path]);
      if (!tracked.split("\0").includes(path)) throw new Error("Cannot discard an untracked file.");
      await run(root, ["checkout", "--", path]);
      break;
    }
    case "commit": {
      const message = typeof body.message === "string" ? body.message.trim() : "";
      if (!message || message.includes("\0")) throw new Error("Enter a valid commit message.");
      await run(root, ["commit", "-m", message], output);
      break;
    }
    case "checkout":
      await checkoutGitBranch(workspace, body);
      break;
    case "remote": {
      const { action } = body;
      if (action !== "fetch" && action !== "pull" && action !== "push") throw new Error("Invalid Git remote action.");
      await run(root, [action], output);
      break;
    }
    default:
      throw new Error("Unknown Git action.");
  }
  return gitStatus(workspace);
}
