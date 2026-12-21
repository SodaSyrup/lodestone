import { useState } from "react";
import type { CreateVersionRequest } from "@lodestone/protocol";
import { WorkspaceModal } from "./workspace";

function nextPatch(current: string) {
  const match = /^(\d+\.\d+\.)(\d+)(?:[-+].+)?$/.exec(current);
  return match ? match[1] + (BigInt(match[2]) + 1n).toString() : "";
}

export function VersionDialog({ current, isRepo, hasManifest, close, create, freeze }: {
  current: string;
  isRepo: boolean;
  hasManifest: boolean;
  close: () => void;
  create: (request: CreateVersionRequest) => Promise<void>;
  freeze: (label: string) => Promise<void>;
}) {
  const [version, setVersion] = useState(() => nextPatch(current));
  const [createGitBranch, setCreateGitBranch] = useState(true);
  const [updatePakkuVersion, setUpdatePakkuVersion] = useState(true);
  const [freezeCurrent, setFreezeCurrent] = useState(true);
  const [freezeOnly, setFreezeOnly] = useState(false);
  const [freezeLabel, setFreezeLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const label = version.trim();

  return <WorkspaceModal title={freezeOnly ? "Freeze Version" : "New Version"} titleId="version-title"
    className="version-dialog" close={close}>
    <form onSubmit={async (event) => {
      event.preventDefault();
      if (saving) return;
      setSaving(true);
      setError("");
      try {
        if (freezeOnly) await freeze(freezeLabel.trim());
        else await create({ version: label, createGitBranch: isRepo && createGitBranch,
          updatePakkuVersion: hasManifest && updatePakkuVersion, freezeCurrent });
      } catch (failure) {
        setError((failure as Error).message);
      } finally {
        setSaving(false);
      }
    }}>
      {freezeOnly ? <label>Version label
        <input required maxLength={80} value={freezeLabel} disabled={saving}
          onChange={(event) => setFreezeLabel(event.target.value)} />
      </label> : <>
        <label>New version
          <input required value={version} disabled={saving} placeholder="0.14.0"
            onChange={(event) => setVersion(event.target.value)} />
        </label>
        <label className="version-option">
          <input type="checkbox" checked={isRepo && createGitBranch} disabled={!isRepo || saving}
            onChange={(event) => setCreateGitBranch(event.target.checked)} />
          <span>Create and switch to Git branch "{label}"{!isRepo && <small>No Git repository in the workspace.</small>}</span>
        </label>
        <label className="version-option">
          <input type="checkbox" checked={hasManifest && updatePakkuVersion} disabled={!hasManifest || saving}
            onChange={(event) => setUpdatePakkuVersion(event.target.checked)} />
          <span>Update pakku.json version to "{label}"{!hasManifest && <small>No pakku.json in the pack folder.</small>}</span>
        </label>
        <label className="version-option">
          <input type="checkbox" checked={freezeCurrent} disabled={saving}
            onChange={(event) => setFreezeCurrent(event.target.checked)} />
          <span>Freeze current version ("{current}") as comparison baseline</span>
        </label>
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" disabled={saving} onClick={() => {
          setFreezeOnly(!freezeOnly);
          setError("");
        }}>{freezeOnly ? "Back" : "Freeze Only"}</button>
        <button className="primary-button" disabled={saving || !(freezeOnly ? freezeLabel.trim() : label)}>
          {freezeOnly ? "Freeze Snapshot" : "Create Version"}
        </button>
      </div>
    </form>
  </WorkspaceModal>;
}
