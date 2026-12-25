import { runtimeRoot } from "./runtime-paths";
import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { GitCommitDetail, GitDiffResult, GitRefBadge, GitFileChange, GitStatusSummary, ReleaseVersionRequest, ReleaseVersionResult, WorkspaceConfig } from "@lodestone/protocol";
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

async function remoteBranchNames(root: string) {
  const refs = await run(root, ["branch", "-r", "--format=%(refname:short)%09%(symref)"]);
  return refs.split("\n").flatMap((line) => {
    const [name, target] = line.split("\t");
    return name && !target ? [name] : [];
  });
}

function readRefs(decorations: string, remoteBranches: string[], localBranches: string[]): GitRefBadge[] {
  return decorations.split(", ").flatMap<GitRefBadge>((ref) => {
    if (ref.startsWith("HEAD -> ")) return [{ name: ref.slice(8), kind: "head" }];
    if (ref.startsWith("tag: ")) return [{ name: ref.slice(5), kind: "tag" }];
    if (ref === "HEAD") return [{ name: ref, kind: "head" }];
    if (!ref) return [];
    const remote = remoteBranches.includes(ref) || !localBranches.includes(ref) && ref.includes("/");
    return [{ name: ref, kind: remote ? "remote" : "local" }];
  });
}

export async function gitStatus(workspace: WorkspaceConfig): Promise<GitStatusSummary> {
  const root = workspaceRoot(workspace);
  const empty = { workspaceRoot: root, isRepo: false, branch: null, upstream: null,
    ahead: 0, behind: 0, branches: [], remoteBranches: [], files: [], commits: [] };
  if (!root) return empty;
  const prefix = await repositoryPrefix(root);
  if (prefix === null) return empty;
  const [status, localRefs, remoteBranches, hasHead] = await Promise.all([
    run(root, ["status", "--porcelain=v1", "-b", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=none"]),
    run(root, ["branch", "--format=%(refname:short)"]),
    remoteBranchNames(root),
    headExists(root),
  ]);
  const [header, ...entries] = status.split("\0");
  const files = new Map<string, GitFileChange>();
  for (const entry of entries) {
    if (!entry || !entry.slice(3).startsWith(prefix)) continue;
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
  const branches = localRefs.split("\n").filter((branch) => branch && !branch.startsWith("("));
  const history = hasHead || branches.length || remoteBranches.length
    ? await run(root, ["log", "--all", "--topo-order", "-n", "60", "-z", "--decorate=short",
        "--pretty=format:%H%x00%h%x00%P%x00%D%x00%s%x00%an%x00%aI"])
    : "";
  const fields = history.split("\0");
  const commits = [];
  for (let i = 0; i + 6 < fields.length; i += 7) {
    const [hash, shortHash, parents, refs, subject, author, date] = fields.slice(i, i + 7);
    commits.push({ hash, shortHash, parents: parents ? parents.split(" ") : [],
      refs: readRefs(refs, remoteBranches, branches), subject, author, date });
  }
  return { ...empty, ...readBranch(header), isRepo: true, hasUncommittedChanges: entries.some(Boolean),
    files: [...files.values()], branches, remoteBranches, commits };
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
      !(await git(runtimeRoot, ["check-ref-format", "--branch", branch])).ok) {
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

function commitHash(value: string) {
  if (!/^[0-9a-f]{7,40}$/i.test(value)) throw new Error("Enter a valid commit hash.");
  return value;
}

export async function gitCommitDetail(workspace: WorkspaceConfig, value: string): Promise<GitCommitDetail> {
  const hash = commitHash(value);
  const root = await requireRepository(workspace);
  const prefix = await repositoryPrefix(root) ?? "";
  const [detail, changes, remoteBranches, localRefs] = await Promise.all([
    run(root, ["show", "--no-patch", "--decorate=short", "--format=%H%x00%h%x00%P%x00%D%x00%s%x00%b%x00%an%x00%aI", hash, "--"]),
    run(root, ["diff-tree", "--no-commit-id", "--name-status", "-r", "--root", "--diff-merges=first-parent", "--no-renames", "-z", hash, "--"]),
    remoteBranchNames(root),
    run(root, ["branch", "--format=%(refname:short)"]),
  ]);
  const [fullHash, shortHash, parents, refs, subject, body, author, date] = detail.trimEnd().split("\0");
  if (!date) throw new Error("Select a commit.");
  const files = [];
  const fields = changes.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [status, path] = fields.slice(i, i + 2);
    if (path.startsWith(prefix)) files.push({ status, path: path.slice(prefix.length) });
  }
  return { hash: fullHash, shortHash, subject, body, author, date, parents: parents ? parents.split(" ") : [],
    refs: readRefs(refs, remoteBranches, localRefs.split("\n")), files };
}

export async function gitDiff(workspace: WorkspaceConfig, query: URLSearchParams): Promise<GitDiffResult> {
  const path = filePath(query.get("path"));
  const value = query.get("staged");
  if (value !== null && value !== "true" && value !== "false") throw new Error("Invalid staged option.");
  let staged = value === "true";
  const root = await requireRepository(workspace);
  const options = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
  const commit = query.get("commit");
  if (commit !== null) {
    const diff = await run(root, ["show", "--format=", ...options, "--first-parent", "--diff-merges=first-parent", commitHash(commit), "--", path]);
    return { path, staged: false, commit, diff };
  }
  let diff = await run(root, ["diff", ...options, ...(staged ? ["--cached"] : []), "--", path]);
  if (!diff && !staged) {
    diff = await run(root, ["diff", ...options, "--cached", "--", path]);
    staged = !!diff;
  }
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

export class GitReleaseConflict extends Error {}

async function validateReleaseRef(root: string, value: unknown, prefix: string, label: string) {
  if (typeof value !== "string" || !value || value.startsWith("-") || value.includes("\0") ||
      !(await git(root, ["check-ref-format", prefix + value])).ok) {
    throw new Error(`Enter a valid ${label}.`);
  }
  return value;
}

export async function releaseGitVersion(
  workspace: WorkspaceConfig,
  request: ReleaseVersionRequest,
  output: Output,
  freeze: () => string | undefined,
): Promise<Omit<ReleaseVersionResult, "status">> {
  const folder = await requireRepository(workspace);
  const root = (await run(folder, ["rev-parse", "--show-toplevel"])).slice(0, -1);
  if (await run(root, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"])) {
    throw new GitReleaseConflict("Commit or stash uncommitted changes before releasing.");
  }
  const { version, createTag = true, mergeIntoTarget = true, deleteMergedBranch = true,
    freezeSnapshot = true, pushToOrigin = false } = request;
  const tagName = await validateReleaseRef(root, request.tagName === undefined ? `v${version}` : request.tagName,
    "refs/tags/", "Git tag name");
  const tagRef = `refs/tags/${tagName}`;
  if (createTag && (await git(root, ["rev-parse", "--verify", "--quiet", tagRef])).ok) {
    throw new GitReleaseConflict(`Git tag "${tagName}" already exists.`);
  }

  const head = await git(root, ["symbolic-ref", "--quiet", "HEAD"]);
  if (!head.ok || !(await headExists(root))) throw new Error("Check out a branch with a commit before releasing.");
  const currentBranch = head.stdout.slice("refs/heads/".length, -1);
  const defaultBranch = await branchExists(root, "main") ? "main"
    : await branchExists(root, "master") ? "master" : currentBranch;
  const targetBranch = await validateReleaseRef(root, request.targetBranch === undefined ? defaultBranch : request.targetBranch,
    "refs/heads/", "target branch name");
  const merge = mergeIntoTarget && currentBranch !== targetBranch;
  if ((merge || pushToOrigin) && !(await branchExists(root, targetBranch))) {
    throw new Error(`Local branch "${targetBranch}" does not exist.`);
  }
  const operationPaths = (await run(root, ["rev-parse", "--git-path", "MERGE_HEAD", "--git-path", "CHERRY_PICK_HEAD",
    "--git-path", "REVERT_HEAD", "--git-path", "rebase-merge", "--git-path", "rebase-apply"])).trimEnd().split("\n");
  for (const path of operationPaths) {
    const exists = await stat(resolve(root, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (exists) throw new GitReleaseConflict("Finish the Git operation in progress before releasing.");
  }

  const result: Omit<ReleaseVersionResult, "status"> = { version, targetBranch, pushed: false };
  const message = `Release ${tagName}`;
  if (merge) {
    await run(root, ["checkout", targetBranch, "--"], output);
    const merged = await git(root, ["merge", "--no-ff", "-m", message, `refs/heads/${currentBranch}`], output);
    if (!merged.ok) {
      const error = [merged.stdout.trim(), merged.stderr.trim()].filter(Boolean).join("\n") || "The Git merge failed.";
      try {
        if ((await git(root, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"])).ok) {
          await run(root, ["merge", "--abort"], output);
        }
        await run(root, ["checkout", currentBranch, "--"], output);
      } catch (recovery) {
        throw new GitReleaseConflict(`${error}\nCould not restore "${currentBranch}": ${(recovery as Error).message}`);
      }
      throw new GitReleaseConflict(error);
    }
    result.mergedFromBranch = currentBranch;
  }
  if (createTag) {
    await run(root, ["tag", "-a", tagName, "-m", message], output);
    result.tagName = tagName;
  }
  if (deleteMergedBranch && result.mergedFromBranch) {
    await run(root, ["branch", "-d", currentBranch], output);
    result.deletedBranch = currentBranch;
  }
  if (freezeSnapshot) result.frozenSnapshotId = freeze();
  if (pushToOrigin) {
    await run(root, ["push", "origin", `refs/heads/${targetBranch}`], output);
    if (createTag) await run(root, ["push", "origin", tagRef], output);
    result.pushed = true;
  }
  return result;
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
      if (body.paths !== undefined && !Array.isArray(body.paths)) throw new Error("Enter a list of file paths.");
      const paths = Array.isArray(body.paths) ? body.paths.map(filePath) : [];
      if (paths.length) await run(root, ["add", "-A", "--", ...paths]);
      await run(root, ["commit", ...(body.amend === true ? ["--amend"] : []), "-m", message,
        ...(paths.length ? ["--", ...paths] : [])], output);
      if (body.push === true) await run(root, ["push"], output);
      break;
    }
    case "rollback": {
      if (!Array.isArray(body.paths) || !body.paths.length) throw new Error("Select at least one file.");
      const paths = [...new Set(body.paths.map(filePath))];
      const hasHead = await headExists(root);
      const [index, head] = await Promise.all([
        run(root, ["ls-files", "-z", "--", ...paths]),
        hasHead ? run(root, ["ls-tree", "-r", "--name-only", "-z", "HEAD", "--", ...paths]) : "",
      ]);
      const inHead = new Set(head.split("\0"));
      const tracked = new Set(index.split("\0"));
      if (paths.some((path) => !tracked.has(path) && !inHead.has(path))) {
        throw new Error("Rollback requires tracked files.");
      }
      const restore = paths.filter((path) => inHead.has(path));
      const added = paths.filter((path) => !inHead.has(path));
      if (restore.length) await run(root, ["checkout", "HEAD", "--", ...restore], output);
      if (added.length) {
        if (hasHead) await run(root, ["reset", "HEAD", "--", ...added], output);
        else await run(root, ["rm", "-f", "--cached", "--", ...added], output);
      }
      break;
    }
    case "branch_delete": {
      const branch = await validateBranchName(body.branch);
      await run(root, ["branch", body.force === true ? "-D" : "-d", "--", branch], output);
      break;
    }
    case "merge": {
      const branch = await validateBranchName(body.branch);
      const ref = await branchExists(root, branch) ? `refs/heads/${branch}` : `refs/remotes/${branch}`;
      await run(root, ["merge", "--no-edit", "--", ref], output);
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
