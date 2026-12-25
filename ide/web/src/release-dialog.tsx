import { useState } from "react";
import type { GitStatusSummary, ReleaseVersionRequest } from "@lodestone/protocol";
import { WorkspaceModal } from "./workspace";

export function ReleaseDialog({ current, git, close, release }: {
  current: string;
  git: GitStatusSummary;
  close: () => void;
  release: (request: ReleaseVersionRequest) => Promise<void>;
}) {
  const [version, setVersion] = useState(current);
  const [customTag, setCustomTag] = useState<string>();
  const [targetBranch, setTargetBranch] = useState(() =>
    ["main", "master"].find((branch) => git.branches.includes(branch)) ?? git.branch ?? "");
  const [merge, setMerge] = useState(true);
  const [createTag, setCreateTag] = useState(true);
  const [deleteBranch, setDeleteBranch] = useState(true);
  const [freezeSnapshot, setFreezeSnapshot] = useState(true);
  const [pushToOrigin, setPushToOrigin] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const label = version.trim();
  const tagName = customTag ?? `v${label}`;
  const canMerge = git.branch !== targetBranch;
  const mergeIntoTarget = canMerge && merge;
  const dirty = git.hasUncommittedChanges ?? git.files.length > 0;

  return <WorkspaceModal title="Release version" titleId="release-title" className="version-dialog" close={close}>
    <form onSubmit={async (event) => {
      event.preventDefault();
      if (saving || dirty || !label || !tagName || !targetBranch) return;
      setSaving(true);
      setError("");
      try {
        await release({ version: label, tagName, targetBranch, mergeIntoTarget, createTag,
          deleteMergedBranch: mergeIntoTarget && deleteBranch, freezeSnapshot, pushToOrigin });
      } catch (failure) {
        setError((failure as Error).message);
      } finally {
        setSaving(false);
      }
    }}>
      <label>Version
        <input required maxLength={80} value={version} disabled={saving}
          onChange={(event) => setVersion(event.target.value)} />
      </label>
      <label>Git tag
        <input required value={tagName} disabled={saving}
          onChange={(event) => setCustomTag(event.target.value)} />
      </label>
      <label>Merge into branch
        <select value={targetBranch} disabled={saving} onChange={(event) => setTargetBranch(event.target.value)}>
          {git.branches.map((branch) => <option key={branch}>{branch}</option>)}
        </select>
      </label>
      {canMerge && <label className="version-option">
        <input type="checkbox" checked={merge} disabled={saving}
          onChange={(event) => setMerge(event.target.checked)} />
        <span>Merge "{git.branch}" into "{targetBranch}"</span>
      </label>}
      <label className="version-option">
        <input type="checkbox" checked={createTag} disabled={saving}
          onChange={(event) => setCreateTag(event.target.checked)} />
        <span>Create annotated Git tag "{tagName}"</span>
      </label>
      {canMerge && <label className="version-option">
        <input type="checkbox" checked={mergeIntoTarget && deleteBranch} disabled={saving || !mergeIntoTarget}
          onChange={(event) => setDeleteBranch(event.target.checked)} />
        <span>Delete merged branch "{git.branch}"</span>
      </label>}
      <label className="version-option">
        <input type="checkbox" checked={freezeSnapshot} disabled={saving}
          onChange={(event) => setFreezeSnapshot(event.target.checked)} />
        <span>Freeze release snapshot ("{label}")</span>
      </label>
      <label className="version-option">
        <input type="checkbox" checked={pushToOrigin} disabled={saving}
          onChange={(event) => setPushToOrigin(event.target.checked)} />
        <span>{createTag ? "Push branch and tag to origin" : "Push branch to origin"}</span>
      </label>
      {dirty && <p role="alert">Commit or stash uncommitted changes before releasing.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" onClick={close}>Cancel</button>
        <button className="primary-button" disabled={saving || dirty || !label || !tagName || !targetBranch}>
          {saving ? "Releasing…" : "Release version"}
        </button>
      </div>
    </form>
  </WorkspaceModal>;
}
