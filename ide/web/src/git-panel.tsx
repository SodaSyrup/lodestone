import { useMemo, useEffect, useRef, useState } from "react";
import type { GitCommitDetail, GitCommitEntry, GitDiffResult, GitFileChange, GitStatusSummary } from "@lodestone/protocol";
import { Icon } from "./workbench";
import { postJson } from "./api";
import { getJson } from "./compare";

type GitAction = "init" | "rollback" | "merge" | "branch_delete" | "commit" | "checkout" | "remote";
export type GitSelection = { path: string; staged?: boolean; commit?: string; shortHash?: string };

export function useGit(workspaceRevision: number) {
  const [status, setStatus] = useState<GitStatusSummary>();
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const request = useRef(0);

  async function refresh() {
    if (pending.current) return;
    const id = ++request.current;
    try {
      const next = await getJson<GitStatusSummary>("/api/git/status");
      if (request.current === id) {
        setStatus(next);
        setError("");
      }
    } catch (failure) {
      if (request.current === id) setError((failure as Error).message);
    }
  }

  useEffect(() => {
    setStatus(undefined);
    setActionError("");
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 5000);
    return () => { window.clearInterval(timer); request.current++; };
  }, [workspaceRevision]);

  async function run(action: GitAction, body: object = {}) {
    if (pending.current) return false;
    pending.current = true;
    const id = ++request.current;
    setBusy(true);
    setActionError("");
    try {
      const next = await postJson<GitStatusSummary>(`/api/git/${action}`, body);
      if (request.current === id) setStatus(next);
      return true;
    } catch (failure) {
      if (request.current === id) {
        setActionError((failure as Error).message);
        const next = await getJson<GitStatusSummary>("/api/git/status").catch(() => undefined);
        if (next && request.current === id) setStatus(next);
      }
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
      if (request.current !== id) void refresh();
    }
  }

  return { status, error: actionError || error, busy, run, refresh: () => {
    setActionError("");
    return refresh();
  } };
}

type Git = ReturnType<typeof useGit>;
type OpenFile = (path: string) => Promise<void>;
type OpenDiff = (selection: GitSelection) => void;

function fileCode(file: GitFileChange) {
  return file.untracked && !file.staged && !file.unstaged ? "?"
    : file.workTreeStatus !== " " ? file.workTreeStatus : file.indexStatus;
}

function rollback(git: Git, paths: string[]) {
  const target = paths.length === 1 ? paths[0] : `${paths.length} files`;
  if (paths.length && window.confirm(`Roll back changes to ${target}?`)) void git.run("rollback", { paths });
}

function CheckAll({ files, checked, toggle, label }: {
  files: GitFileChange[];
  checked: (file: GitFileChange) => boolean;
  toggle: (files: GitFileChange[], value: boolean) => void;
  label: string;
}) {
  const count = files.filter(checked).length;
  return <label className="git-group-label">
    <input type="checkbox" checked={files.length > 0 && count === files.length} disabled={!files.length}
      ref={(input) => { if (input) input.indeterminate = count > 0 && count < files.length; }}
      onChange={(event) => toggle(files, event.target.checked)} />
    {label} <span className="git-muted">{files.length}</span>
  </label>;
}

type Folder = { folders: Map<string, Folder>; files: GitFileChange[] };

function folderTree(files: GitFileChange[]) {
  const root: Folder = { folders: new Map(), files: [] };
  for (const file of files) {
    let node = root;
    for (const part of file.path.split("/").slice(0, -1)) {
      let child = node.folders.get(part);
      if (!child) {
        child = { folders: new Map(), files: [] };
        node.folders.set(part, child);
      }
      node = child;
    }
    node.files.push(file);
  }
  return root;
}

function FileTree({ folder, renderFile }: { folder: Folder; renderFile: (file: GitFileChange) => React.ReactNode }) {
  return <>
    {[...folder.folders].map(([name, child]) => <details className="git-folder" key={name} open>
      <summary>{name}</summary><FileTree folder={child} renderFile={renderFile} />
    </details>)}
    {folder.files.map(renderFile)}
  </>;
}

export function GitPanel({ git, openWorkspace, openFile, openDiff, selected, showOutput, openRelease }: {
  git: Git;
  openWorkspace: () => void;
  openFile: OpenFile;
  openDiff: OpenDiff;
  selected?: GitSelection;
  showOutput: () => void;
  openRelease?: () => void;
}) {
  const { status, error, busy, refresh, run } = git;
  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [grouped, setGrouped] = useState(false);
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const changes = status?.files.filter((file) => file.staged || file.unstaged) ?? [];
  const unversioned = status?.files.filter((file) => file.untracked && !file.staged && !file.unstaged) ?? [];
  const checked = (file: GitFileChange) => checks[file.path] ?? (file.staged || file.unstaged);
  const paths = [...changes, ...unversioned].filter(checked).map(({ path }) => path);
  const rollbackPaths = changes.filter(checked).map(({ path }) => path);

  function toggle(files: GitFileChange[], value: boolean) {
    setChecks((previous) => ({ ...previous, ...Object.fromEntries(files.map(({ path }) => [path, value])) }));
  }

  useEffect(() => {
    if (!status) return;
    const paths = new Set(status.files.map(({ path }) => path));
    setChecks((previous) => Object.fromEntries(Object.entries(previous).filter(([path]) => paths.has(path))));
  }, [status]);

  function renderFile(file: GitFileChange) {
    const { path } = file;
    const parts = path.split("/");
    const name = parts.pop();
    const code = fileCode(file);
    return <div className="git-file-row" key={path}>
      <input type="checkbox" aria-label={`Include ${path}`} checked={checked(file)}
        onChange={(event) => toggle([file], event.target.checked)} />
      <button className="git-file-select" title={path} aria-pressed={!selected?.commit && selected?.path === path}
        onClick={() => openDiff({ path })}>
        <span className="git-file-status" data-status={code}>{code}</span>
        <span className="git-file-name" data-status={code}>{name}</span>
        {!grouped && <span className="git-file-directory git-muted"><bdi>{parts.join("/")}</bdi></span>}
      </button>
      <div className="git-file-actions">
        <button disabled={code === "D"} title="Open File" aria-label={`Open ${path}`} onClick={() => void openFile(path)}>Open</button>
        {(file.staged || file.unstaged) && <button disabled={busy} title="Roll back"
          aria-label={`Roll back ${path}`} onClick={() => rollback(git, [path])}>↶</button>}
      </div>
    </div>;
  }

  function fileGroup(label: string, files: GitFileChange[]) {
    return <section className="git-change-group">
      <CheckAll {...{ files, checked, toggle, label }} />
      {grouped ? <FileTree folder={folderTree(files)} renderFile={renderFile} /> : files.map(renderFile)}
    </section>;
  }

  async function commit(push: boolean) {
    showOutput();
    if (await run("commit", { message, paths, amend, push })) {
      setMessage("");
      setAmend(false);
    }
  }

  const commitReason = !message.trim() ? "Write a commit message"
    : !paths.length && (!amend || status?.files.some((file) => file.staged)) ? "Select at least one file"
    : busy ? "Git is busy" : undefined;
  return <section className="git-panel" aria-label="Source Control">
    {error && <p className="git-error" role="alert">{error}</p>}
    {!status ? <div className="empty-editor">
      {error ? <button onClick={() => void refresh()}>Retry</button> : <p role="status">Loading Git status…</p>}
    </div> : !status.workspaceRoot ? <div className="empty-editor">
      <p>Set a pack or instance folder to use Source Control.</p>
      <button onClick={openWorkspace}>Open Workspace Settings</button>
    </div> : !status.isRepo ? <div className="empty-editor">
      <p>This workspace has no Git repository.</p>
      <button className="primary-button" disabled={busy} onClick={() => void run("init")}>Initialize Git Repository</button>
    </div> : <>
      <div className="git-toolbar">
        <button disabled={busy} onClick={() => void refresh()} title="Refresh" aria-label="Refresh">Refresh</button>
        <button disabled={busy || !rollbackPaths.length} onClick={() => rollback(git, rollbackPaths)} title="Roll back" aria-label="Roll back">Roll back</button>
        <button aria-pressed={grouped} onClick={() => setGrouped(!grouped)} title="Group by folder" aria-label="Group by folder">Group</button>
        <button disabled={!openRelease || busy || !status.branch || !status.commits.length} onClick={openRelease} title="Release…" aria-label="Release…">Release…</button>
      </div>
      <div className="git-changelist">
        {fileGroup("Changes", changes)}
        {fileGroup("New files", unversioned)}
      </div>
      <form className="git-commit" onSubmit={(event) => { event.preventDefault(); void commit(false); }}>
        <textarea rows={4} aria-label="Commit message" placeholder="Commit message" value={message}
          disabled={busy} onChange={(event) => setMessage(event.target.value)} />
        <div className="git-commit-buttons">
          <button className="primary-button" title={commitReason} disabled={!!commitReason}>Commit</button>
          <button type="button" title={commitReason} disabled={!!commitReason}
            onClick={() => void commit(true)}>Commit and push…</button>
          <label title="Amend last commit"><input aria-label="Amend last commit" type="checkbox" checked={amend} disabled={busy || !status.commits.length}
            onChange={(event) => setAmend(event.target.checked)} /> Amend<span> last commit</span></label>
        </div>
      </form>
    </>}
  </section>;
}

export function GitBranchWidget({ git, showOutput, openLog, openRelease }: {
  git: Git;
  showOutput: () => void;
  openLog: () => void;
  openRelease?: () => void;
}) {
  const { status, busy, error, run } = git;
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [selected, setSelected] = useState("");
  const target = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !target.current?.contains(event.target)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  if (!status?.isRepo) return null;
  function branchList(label: string, branches: string[], local: boolean) {
    return <section className="git-branches-list">
      <h3>{label}</h3>
      {branches.filter((name) => name.toLowerCase().includes(filter.trim().toLowerCase())).map((branch) => {
        const current = local && branch === status?.branch;
        return <div key={branch}>
          <button className="git-branch-row" aria-current={current ? "true" : undefined} aria-expanded={!current ? selected === branch : undefined}
            onClick={() => setSelected(selected === branch || current ? "" : branch)}>
            <Icon name="git" />{branch}{current && <span className="git-muted">Current</span>}
          </button>
          {!current && selected === branch && <div className="git-branch-actions">
            {local && <button disabled={busy} onClick={() => void run("checkout", { branch }).then((ok) => { if (ok) setOpen(false); })}>Checkout</button>}
            <button disabled={busy} onClick={() => void run("merge", { branch }).then((ok) => { if (ok) setOpen(false); })}>Merge</button>
            {local && <button disabled={busy} onClick={() => {
              if (window.confirm(`Delete branch ${branch}?`)) void run("branch_delete", { branch });
            }}>Delete</button>}
          </div>}
        </div>;
      })}
    </section>;
  }

  return <div className="git-branch-widget" ref={target}>
    <button className="git-status-button" ref={trigger} aria-haspopup="dialog" aria-expanded={open}
      title={status.upstream ?? "Git Branches"} onClick={() => setOpen(!open)}>
      <Icon name="git" />{status.branch ?? "Detached HEAD"}
      {status.ahead > 0 && <span aria-label={`${status.ahead} commits ahead`}>↑{status.ahead}</span>}
      {status.behind > 0 && <span aria-label={`${status.behind} commits behind`}>↓{status.behind}</span>}
    </button>
    {open && <div className="git-branch-popup" role="dialog" aria-label="Git Branches">
      <div className="git-branch-search">
        <input autoFocus aria-label="Search branches" placeholder="Search branches..." value={filter}
          onChange={(event) => setFilter(event.target.value)} />
        <button aria-expanded={creating} onClick={() => setCreating(!creating)}>+ New Branch...</button>
      </div>
      {creating && <form className="git-branch-search" onSubmit={(event) => {
        event.preventDefault();
        void run("checkout", { branch: name.trim(), create: true }).then((ok) => {
          if (ok) { setName(""); setCreating(false); setOpen(false); }
        });
      }}>
        <input aria-label="New branch name" placeholder="New branch name" value={name}
          onChange={(event) => setName(event.target.value)} />
        <button disabled={busy || !name.trim()}>Create</button>
      </form>}
      <div className="git-toolbar">
        {(["pull", "fetch", "push"] as const).map((action) => <button key={action} disabled={busy}
          onClick={() => { showOutput(); void run("remote", { action }); }}>
          {{ pull: "Update (Pull)", fetch: "Fetch", push: "Push" }[action]}
        </button>)}
        <button onClick={() => { setOpen(false); openLog(); }}>Open Git Log</button>
        <button disabled={!openRelease || busy || !status.branch || !status.commits.length}
          onClick={() => { setOpen(false); openRelease?.(); }}>Release Version...</button>
      </div>
      {error && <p className="git-error" role="alert">{error}</p>}
      <div className="git-branch-scroll">
        {branchList("Local", status.branches, true)}
        {!!status.remoteBranches?.length && branchList("Remote", status.remoteBranches, false)}
      </div>
    </div>}
  </div>;
}

const laneColors = ["#56a8f5", "#6aab73", "#c89af1", "#e7ae60", "#e2818d", "#55bfb5"];
const graphRowHeight = 29;
const laneX = (index: number) => 9 + index * 12;

function commitGraph(commits: GitCommitEntry[]) {
  let lanes: { hash: string; color: string }[] = [];
  let color = 0;
  let width = 24;
  const rows = commits.map((commit) => {
    let index = lanes.findIndex(({ hash }) => hash === commit.hash);
    const incoming = index !== -1;
    if (!incoming) {
      index = lanes.length;
      lanes.push({ hash: commit.hash, color: laneColors[color++ % laneColors.length] });
    }
    const before = lanes;
    const active = before[index];
    const after = before.filter((lane) => lane !== active);
    for (const [i, parent] of commit.parents.entries()) {
      if (after.some(({ hash }) => hash === parent)) continue;
      after.splice(Math.min(index + i, after.length), 0, {
        hash: parent,
        color: i === 0 ? active.color : laneColors[color++ % laneColors.length],
      });
    }
    const edges = before.flatMap((lane, i) => {
      if (lane === active) return [];
      return [{ from: i, to: after.indexOf(lane), color: lane.color, top: true }];
    });
    for (const parent of commit.parents) {
      const to = after.findIndex(({ hash }) => hash === parent);
      edges.push({ from: index, to, color: after[to].color, top: false });
    }
    lanes = after;
    width = Math.max(width, laneX(Math.max(before.length, after.length) - 1) + 10);
    return { index, incoming, color: active.color, edges };
  });
  return { rows, width };
}

function compactDate(date: string) {
  return new Date(date).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function GitLogPanel({ git, openDiff }: { git: Git; openDiff: OpenDiff }) {
  const { status, error, busy, run, refresh } = git;
  const [filter, setFilter] = useState("");
  const [branch, setBranch] = useState("");
  const [selected, setSelected] = useState("");
  const [detail, setDetail] = useState<{ hash: string; commit?: GitCommitDetail; error?: string }>();
  const entries = status?.commits;
  const { commits, graph } = useMemo(() => {
    const all = entries ?? [];
    const reachable = new Set<string>();
    const needle = filter.trim().toLowerCase();
    const commits = all.filter((commit) => {
      if (branch) {
        const include = reachable.has(commit.hash) || commit.refs.some((ref) => ref.name === branch && ref.kind !== "tag");
        if (!include) return false;
        for (const parent of commit.parents) reachable.add(parent);
      }
      return [commit.subject, commit.author, commit.hash].some((value) => value.toLowerCase().includes(needle));
    });
    // With a text filter, only render connectors between displayed commits.
    const shown = new Set(commits.map(({ hash }) => hash));
    const graph = commitGraph(needle ? commits.map((commit) => ({
      ...commit, parents: commit.parents.filter((parent) => shown.has(parent)),
    })) : commits);
    return { commits, graph };
  }, [entries, branch, filter]);
  const hash = commits.some((commit) => commit.hash === selected) ? selected : commits[0]?.hash;
  const active = detail?.hash === hash ? detail?.commit : undefined;

  useEffect(() => {
    if (!hash) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ hash });
    void getJson<GitCommitDetail>(`/api/git/commit?${query}`, controller.signal).then((commit) => {
      if (!controller.signal.aborted) setDetail({ hash, commit });
    }).catch((failure: Error) => {
      if (!controller.signal.aborted) setDetail({ hash, error: failure.message });
    });
    return () => controller.abort();
  }, [hash]);

  return <section className="git-log" aria-label="Git Log">
    <div className="git-toolbar">
      <input aria-label="Filter by message, author, hash" placeholder="Filter by message, author, hash..."
        value={filter} onChange={(event) => setFilter(event.target.value)} />
      <select aria-label="Filter by branch" value={branch} onChange={(event) => setBranch(event.target.value)}>
        <option value="">All branches</option>
        {[...new Set([...(status?.branches ?? []), ...(status?.remoteBranches ?? [])])].map((name) =>
          <option key={name}>{name}</option>)}
      </select>
      {(["Fetch", "Pull", "Push"] as const).map((label) => <button key={label} disabled={busy || !status?.isRepo}
        onClick={() => void run("remote", { action: label.toLowerCase() })}>{label}</button>)}
      <button disabled={busy} onClick={() => void refresh()}>Refresh</button>
    </div>
    {error && <p className="git-error" role="alert">{error}</p>}
    <div className="git-log-panes">
      <div className="git-log-entries">
        {commits.map((commit, i) => {
          const row = graph.rows[i];
          const x = laneX(row.index);
          const middle = graphRowHeight / 2;
          return <button className="git-log-row" key={commit.hash} aria-pressed={hash === commit.hash}
            title={`${commit.shortHash} · ${commit.subject}`} onClick={() => setSelected(commit.hash)}>
            <svg width={graph.width} height={graphRowHeight} aria-hidden="true">
              {row.edges.map(({ from, to, color, top }, j) =>
                <path key={j} stroke={color} strokeWidth="1.5" fill="none"
                  d={`M ${laneX(from)} ${top ? 0 : middle} C ${laneX(from)} ${middle}, ${laneX(to)} ${middle}, ${laneX(to)} ${graphRowHeight}`} />)}
              {row.incoming && <path d={`M ${x} 0 V ${middle}`} stroke={row.color} strokeWidth="1.5" />}
              <circle cx={x} cy={middle} r="3.5" fill={row.color} />
            </svg>
            <span className="git-log-subject">
              {commit.refs.map(({ name, kind }) => <span className="git-ref" data-kind={kind} key={`${kind}:${name}`}>{name}</span>)}
              <span>{commit.subject}</span>
            </span>
            <span className="git-log-author git-muted">{commit.author}</span>
            <time className="git-muted" dateTime={commit.date}>{compactDate(commit.date)}</time>
          </button>;
        })}
        {!commits.length && <p className="pane-message">{status?.isRepo ? "No matching commits." : "Open a Git workspace to view its log."}</p>}
      </div>
      <div className="git-log-detail">
        {active ? <>
          <strong>{active.subject}</strong>
          {active.body && <p className="git-commit-body">{active.body.trimEnd()}</p>}
          <div className="git-muted">{active.author} · <time dateTime={active.date}>{new Date(active.date).toLocaleString()}</time></div>
          <code className="git-muted">{active.hash}</code>
          <h3>Changed Files <span className="git-muted">{active.files.length}</span></h3>
          {active.files.map(({ path, status }) => <button className="git-detail-file git-file-select" key={path} title={path}
            onClick={() => openDiff({ path, commit: active.hash, shortHash: active.shortHash })}>
            <span className="git-file-status" data-status={status}>{status}</span>
            <span className="git-file-name" data-status={status}>{path}</span>
          </button>)}
        </> : hash && <p className={detail?.hash === hash && detail.error ? "git-error" : "pane-message"}>
          {(detail?.hash === hash && detail.error) || "Loading commit…"}
        </p>}
      </div>
    </div>
  </section>;
}

type DiffLine = { number: number; text: string };
type DiffRow = { note: string; hunk?: boolean } | { before?: DiffLine; after?: DiffLine; changed?: boolean };

function splitDiff(diff: string) {
  const rows: DiffRow[] = [];
  let beforeNumber = 0;
  let afterNumber = 0;
  let inHunk = false;
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  const notes: string[] = [];

  function flush() {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      rows.push({ before: removed[i], after: added[i], changed: true });
    }
    rows.push(...notes.map((note) => ({ note })));
    notes.length = 0;
    removed = [];
    added = [];
  }

  for (const line of diff.replace(/\n$/, "").split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      flush();
      beforeNumber = Number(hunk[1]);
      afterNumber = Number(hunk[2]);
      inHunk = true;
      rows.push({ note: line, hunk: true });
    } else if (inHunk && line.startsWith("-")) {
      removed.push({ number: beforeNumber++, text: line.slice(1) });
    } else if (inHunk && line.startsWith("+")) {
      added.push({ number: afterNumber++, text: line.slice(1) });
    } else if (line === "\\ No newline at end of file" && (removed.length || added.length)) {
      if (!notes.includes(line)) notes.push(line);
    } else {
      flush();
      if (inHunk && line.startsWith(" ")) {
        const text = line.slice(1);
        rows.push({ before: { number: beforeNumber++, text }, after: { number: afterNumber++, text } });
      } else {
        if (line.startsWith("diff --git ")) inHunk = false;
        if (line) rows.push({ note: line });
      }
    }
  }
  flush();
  return rows;
}

export function GitDiff({ selection, git, openFile }: { selection: GitSelection; git: Git; openFile: OpenFile }) {
  const { path, staged = false, commit, shortHash } = selection;
  const [unified, setUnified] = useState(false);
  const [result, setResult] = useState<{ diff?: string; error?: string }>();
  const workingStatus = commit ? undefined : git.status;
  const file = git.status?.files.find((file) => file.path === path);
  const diff = result?.diff;
  const rows = useMemo(() => diff && !unified ? splitDiff(diff) : [], [diff, unified]);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ path, staged: String(staged) });
    if (commit) query.set("commit", commit);
    void getJson<GitDiffResult>(`/api/git/diff?${query}`, controller.signal).then(({ diff }) => {
      if (!controller.signal.aborted) setResult({ diff });
    }).catch((failure: Error) => {
      if (!controller.signal.aborted) setResult({ error: failure.message });
    });
    return () => controller.abort();
  }, [workingStatus, path, staged, commit]);

  function cell(line: DiffLine | undefined, type?: string) {
    return <div className="git-diff-cell" data-type={type} data-empty={!line}>
      <span className="git-line-number">{line?.number}</span><code>{line?.text}</code>
    </div>;
  }

  return <section className="git-diff-document">
    <header className="git-toolbar git-diff-toolbar">
      <code className="git-diff-path" title={path}>{path}</code>
      <span className="git-ref">{commit ? shortHash ?? commit.slice(0, 7) : "Working Tree"}</span>
      <button onClick={() => setUnified(!unified)}>{unified ? "Side-by-Side" : "Unified"}</button>
      <button disabled={!!file && fileCode(file) === "D"} onClick={() => void openFile(path)}>Open File</button>
      {!commit && file && (file.staged || file.unstaged) &&
        <button disabled={git.busy} onClick={() => rollback(git, [path])}>Rollback</button>}
    </header>
    {git.error && <p className="git-error" role="alert">{git.error}</p>}
    {diff ? unified ? <pre className="git-diff">{diff.split("\n").map((line, index) => {
      const type = line.startsWith("@@") ? "hunk"
        : line.startsWith("+") && !line.startsWith("+++ ") ? "added"
        : line.startsWith("-") && !line.startsWith("--- ") ? "removed" : undefined;
      return <span key={index} data-type={type}>{line}{"\n"}</span>;
    })}</pre> : <div className="git-diff-split">
      <div className="git-diff-row git-diff-column-label"><span>Before</span><span>After</span></div>
      {rows.map((row, i) => "note" in row
        ? <div key={i} className="git-diff-note" data-type={row.hunk ? "hunk" : undefined}>{row.note}</div>
        : <div className="git-diff-row" key={i}>
          {cell(row.before, row.changed && row.before ? row.after ? "modified" : "removed" : undefined)}
          {cell(row.after, row.changed && row.after ? row.before ? "modified" : "added" : undefined)}
        </div>)}
    </div> : <p className={result?.error ? "git-error" : "pane-message"} role={result?.error ? "alert" : "status"}>
      {result?.error ?? (result ? "No differences." : "Loading diff…")}
    </p>}
  </section>;
}
