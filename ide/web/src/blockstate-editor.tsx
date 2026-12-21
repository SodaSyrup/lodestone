import { lazy, Suspense, useState } from "react";
import type { BlockEntry } from "@lodestone/protocol";
import { JsonPane, type EditorMode } from "./editor";

const BlockViewer3D = lazy(() => import("./block-viewer-3d"));

export function BlockstateEditor({ block, mode, visible }: { block: BlockEntry; mode: EditorMode; visible: boolean }) {
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState<{ value: string; message: string }>();
  const validOverrides = Object.fromEntries(block.properties
    .filter(({ name, values }) => values.includes(overrides[name]))
    .map(({ name }) => [name, overrides[name]]));
  const state = { ...block.defaultState, ...validOverrides };
  const properties = Object.entries(state).sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}=${value}`).join(",");
  const formatted = properties ? `${block.id}[${properties}]` : block.id;

  const details = [
    ["Block Entity Type", block.blockEntityType],
    ["Hardness", block.destroyTime === undefined ? undefined : block.destroyTime < 0 ? "Unbreakable" : block.destroyTime],
    ["Explosion Resistance", block.explosionResistance],
    ["Light Emission", block.lightEmission],
    ["Requires Correct Tool", block.requiresCorrectTool === undefined ? undefined : block.requiresCorrectTool ? "Yes" : "No"],
  ].filter(([, value]) => value !== undefined);

  return <div className={`editor-content mode-${mode.toLowerCase()}`}>
    {mode !== "JSON" && <div className="blockstate-editor">
      <header className="blockstate-header">
        <h2>{block.name}</h2>
        {block.blockEntityType && <span className="block-entity-badge">Block Entity <code>{block.blockEntityType}</code></span>}
      </header>
      <div className="blockstate-value">
        <code>{formatted}</code>
        <button onClick={async () => {
          try {
            await navigator.clipboard.writeText(formatted);
            setCopied({ value: formatted, message: "Copied." });
          } catch {
            setCopied({ value: formatted, message: "Select the blockstate to copy it." });
          }
        }}>Copy</button>
      </div>
      <span className="copy-status" role="status">{copied?.value === formatted && copied.message}</span>
      {visible && <Suspense fallback={<p role="status">Loading block preview…</p>}>
        <BlockViewer3D id={block.id} state={state} />
      </Suspense>}
      {details.length > 0 && <section className="block-details">
        <h3>Block Properties</h3>
        <dl>{details.map(([label, value]) => <div key={label}>
          <dt>{label}</dt>
          <dd>{label === "Block Entity Type" ? <code>{value}</code> : value}</dd>
        </div>)}</dl>
      </section>}
      <div className="block-properties">
        {block.properties.map(({ name, values }) => <fieldset key={name}>
          <legend>{name}</legend>
          <div className="pills">{values.map((value) => <button key={value} aria-pressed={state[name] === value}
            onClick={() => { setOverrides((current) => ({ ...current, [name]: value })); setCopied(undefined); }}>
            {value}
          </button>)}</div>
        </fieldset>)}
      </div>
    </div>}
    {mode !== "Visual" && <JsonPane entry={block} />}
  </div>;
}
