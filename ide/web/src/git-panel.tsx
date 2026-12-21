import { useEffect, useRef, useState } from "react";
import type { GitDiffResult, GitFileChange, GitStatusSummary } from "@lodestone/protocol";
import { postJson } from "./api";
import { getJson } from "./compare";

type GitAction = "init" | "stage" | "unstage" | "discard" | "commit" | "checkout" | "remote";
export type GitSelection = { path: string; staged: boolean };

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
      if (request.current === id) setActionError((failure as Error).message);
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

export function GitPanel({ git, openWorkspace, openFile, openDiff, selected, showOutput, openRelease }: {
  git: ReturnType<typeof useGit>;
  openWorkspace: () => void;
  openFile: (path: string) => Promise<void>;
  openDiff: (selection: GitSelection) => void;
  selected?: GitSelection;
  showOutput: () => void;
  openRelease?: () => void;
}) {
  const { status, error, busy, refresh, run } = git;
  const [message, setMessage] = useState("");
  const [newBranch, setNewBranch] = useState("");
  const staged = status?.files.filter((file) => file.staged) ?? [];
  const changes = status?.files.filter((file) => file.unstaged || file.untracked) ?? [];

  function fileList(files: GitFileChange[], isStaged: boolean) {
    const action = isStaged ? "Unstage" : "Stage";
    return <section className="git-card">
      <header className="git-section-heading">
        <h2>{isStaged ? "Staged Changes" : "Changes / Untracked"}</h2>
        <button disabled={busy || !files.length} onClick={() => void run(isStaged ? "unstage" : "stage", { all: true })}>
          {action} All
        </button>
      </header>
      {files.length ? <ul className="git-files">{files.map((file) => {
        const code = isStaged ? file.indexStatus : file.untracked ? "?" : file.workTreeStatus;
        return <li key={file.path}>
          <button type="button" className="git-file-select" title={file.path}
            aria-pressed={selected?.path === file.path && selected.staged === isStaged}
            onClick={() => openDiff({ path: file.path, staged: isStaged })}>
            <span className="git-file-status">{code}</span><code>{file.path}</code>
          </button>
          <div className="git-file-actions">
            <button disabled={busy} onClick={() => void run(isStaged ? "unstage" : "stage", { paths: [file.path] })}>{action}</button>
            {!isStaged && <button disabled={busy || file.untracked} onClick={() => {
              if (window.confirm(`Discard unstaged changes to "${file.path}"?`)) void run("discard", { path: file.path });
            }}>Discard</button>}
            <button disabled={busy || (!file.untracked && (file.workTreeStatus === "D" || (file.indexStatus === "D" && !file.unstaged)))} onClick={() => void openFile(file.path)}>Open File</button>
          </div>
        </li>;
      })}</ul> : <p className="git-muted">{isStaged ? "No staged changes." : "No unstaged changes."}</p>}
    </section>;
  }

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
        <label>Branch <select value={status.branch ?? ""} disabled={busy}
          onChange={(event) => void run("checkout", { branch: event.target.value })}>
          {!status.branch && <option value="" disabled>Detached HEAD</option>}
          {status.branch && !status.branches.includes(status.branch) && <option>{status.branch}</option>}
          {status.branches.map((branch) => <option key={branch}>{branch}</option>)}
        </select></label>
        <form onSubmit={(event) => {
          event.preventDefault();
          void run("checkout", { branch: newBranch.trim(), create: true }).then((ok) => { if (ok) setNewBranch(""); });
        }}>
          <input aria-label="New branch name" placeholder="New branch name" value={newBranch}
            disabled={busy} onChange={(event) => setNewBranch(event.target.value)} />
          <button disabled={busy || !newBranch.trim()}>New Branch</button>
        </form>
        <div className="git-remote-actions">
          {(["Fetch", "Pull", "Push"] as const).map((label) => <button key={label} disabled={busy}
            onClick={() => { showOutput(); void run("remote", { action: label.toLowerCase() }); }}>{label}</button>)}
          <button disabled={busy} onClick={() => void refresh()}>Refresh</button>
          <button disabled={!openRelease || busy || !status.branch || !status.commits.length}
            onClick={openRelease}>Release Version...</button>
        </div>
      </div>
      {busy && <p className="git-progress" role="status">Running Git command…</p>}
      <div className="git-sections">
        <form className="git-card git-commit" onSubmit={(event) => {
          event.preventDefault();
          showOutput();
          void run("commit", { message }).then((ok) => { if (ok) setMessage(""); });
        }}>
          <label>Commit message<textarea rows={3} value={message} disabled={busy}
            onChange={(event) => setMessage(event.target.value)} /></label>
          <button className="primary-button" disabled={busy || !message.trim() || !staged.length}>Commit</button>
        </form>
        {fileList(staged, true)}
        {fileList(changes, false)}
        <section className="git-card">
          <header className="git-section-heading"><h2>Recent Commits</h2></header>
          {status.commits.length ? <ul className="git-commits">{status.commits.map((commit) => <li key={commit.hash}>
            <code title={commit.hash}>{commit.shortHash}</code>
            <div><strong>{commit.subject}</strong>
              <div className="git-muted">{commit.author} · <time dateTime={commit.date}>{new Date(commit.date).toLocaleString()}</time></div>
            </div>
          </li>)}</ul> : <p className="git-muted">No commits yet.</p>}
        </section>
      </div>
    </>}
  </section>;
}

export function GitDiff({ selection, status }: { selection: GitSelection; status?: GitStatusSummary }) {
  const { path, staged } = selection;
  const [result, setResult] = useState<{ diff?: string; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ path, staged: String(staged) });
    void getJson<GitDiffResult>(`/api/git/diff?${query}`, controller.signal).then(({ diff }) => {
      if (!controller.signal.aborted) setResult({ diff });
    }).catch((failure: Error) => {
      if (!controller.signal.aborted) setResult({ error: failure.message });
    });
    return () => controller.abort();
  }, [status, path, staged]);

  return <section className="git-diff-document">
    <header className="git-section-heading"><h2>Unified Diff</h2><span>{staged ? "Staged" : "Working tree"}</span></header>
    <code className="git-diff-path">{path}</code>
    {result?.diff ? <pre className="git-diff">{result.diff.split("\n").map((line, index) => {
      const type = line.startsWith("@@") ? "hunk"
        : line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : undefined;
      return <span key={index} data-type={type}>{line}{"\n"}</span>;
    })}</pre> : <p className={result?.error ? "git-error" : "pane-message"} role={result?.error ? "alert" : "status"}>
      {result?.error ?? (result ? "No differences." : "Loading diff…")}
    </p>}
  </section>;
}
