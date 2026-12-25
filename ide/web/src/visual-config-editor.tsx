import { Icon } from "./workbench";
import { useMemo, useState, type ReactNode } from "react";
import type { ConfigSpecEntry } from "@lodestone/protocol";
import { applyConfigChange, parseConfigDocument, type ConfigNode } from "./config-parser";

function label(key: string) {
  return key.slice(key.indexOf(":") + 1).replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, c => c.toUpperCase());
}

function ListEditor({ items, name, change }: { items: unknown[]; name: string; change: (value: unknown[]) => void }) {
  const [added, setAdded] = useState("");
  function add() {
    if (!added.trim()) return;
    const numeric = (items.length === 0 || items.every(item => typeof item === "number")) && Number.isFinite(Number(added));
    change([...items, numeric ? Number(added) : added]);
    setAdded("");
  }
  return <div className="config-list">
    {items.map((item, index) => <div key={index}>
      <Control name={name + " " + (index + 1)} value={item}
        change={next => change(items.map((old, i) => i === index ? next : old))} />
      <button aria-label={`Remove ${name} item ${index + 1}`} onClick={() => change(items.filter((_, i) => i !== index))}>×</button>
    </div>)}
    <div><input aria-label={`New ${name} item`} placeholder="New item" value={added}
      onChange={event => setAdded(event.target.value)} onKeyDown={event => { if (event.key === "Enter") add(); }} />
      <button disabled={!added.trim()} onClick={add}>+ Add</button></div>
  </div>;
}

function Control({ name, value, spec, change }: {
  name: string; value: unknown; spec?: ConfigSpecEntry; change: (value: unknown) => void;
}) {
  const choices = spec?.allowedValues;
  if (choices?.length) return <select aria-label={name} value={JSON.stringify(value)}
    onChange={event => change(JSON.parse(event.target.value))}>
    {!choices.some(choice => choice === value) && <option value={JSON.stringify(value)}>{String(value)}</option>}
    {choices.map(choice => <option key={JSON.stringify(choice)} value={JSON.stringify(choice)}>{String(choice)}</option>)}
  </select>;
  if (typeof value === "boolean") return <button role="switch" aria-label={name} aria-checked={value}
    className="config-switch" onClick={() => change(!value)}>{value ? "On" : "Off"}</button>;
  if (typeof value === "number") {
    const range = spec?.range;
    const step = range && [range.min, range.max, spec?.defaultValue].every(Number.isInteger) ? 1 : "any";
    return <div className="config-number">
      {range && range.max > range.min && range.max - range.min <= 10000 &&
        <input aria-label={name + " slider"} type="range" {...range} step={step} value={value}
          onChange={event => change(event.target.valueAsNumber)} />}
      <input aria-label={name} type="number" {...range} step={step} value={value}
        onChange={event => {
            const n = event.target.valueAsNumber;
            if (Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n))) change(n);
          }} />
    </div>;
  }
  if (Array.isArray(value)) return <ListEditor items={value} name={name} change={change} />;
  const Input = String(value).includes("\n") ? "textarea" : "input";
  return <Input aria-label={name} value={String(value)} onChange={event => change(event.target.value)} />;
}

export function VisualConfigEditor({ filename, content, specs, onChange }: {
  filename: string; content: string; specs?: ConfigSpecEntry[]; onChange: (nextContent: string) => void;
}) {
  const parsed = useMemo(() => parseConfigDocument(filename, content), [filename, content]);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [exceptions, setExceptions] = useState(new Set<string>());
  const byKey = new Map(specs?.map(spec => [spec.key, spec]));
  const query = filter.trim().toLowerCase();
  function expand(all: boolean) {
    setExpanded(all);
    setExceptions(new Set());
  }
  function render(nodes: ConfigNode[]): ReactNode[] {
    const rows: ReactNode[] = [];
    for (const node of nodes) {
      const { key, path, value } = node;
      const spec = byKey.get(path);
      const note = node.comment || spec?.comment;
      if (node.children) {
        const children = render(node.children);
        if (!children.length) continue;
        const open = expanded !== exceptions.has(path);
        rows.push(<section className="config-section" key={path}>
          <button aria-expanded={open} onClick={() => {
            const next = new Set(exceptions);
            if (!next.delete(path)) next.add(path);
            setExceptions(next);
          }}><Icon name="chevron" /> {label(key)} <code>{path}</code></button>
          {open && <>{note && <p>{note}</p>}{children}</>}
        </section>);
        continue;
      }
      const modified = spec?.defaultValue !== undefined && JSON.stringify(value) !== JSON.stringify(spec.defaultValue);
      if (modifiedOnly && specs?.length && !modified) continue;
      if (![path, label(key), note].some(text => text?.toLowerCase().includes(query))) continue;
      function change(next: unknown) {
        try {
          const updated = applyConfigChange(filename, content, path, next);
          setError("");
          onChange(updated);
        } catch {
          setError("Cannot write this value safely. Use Raw mode to edit it.");
        }
      }
      rows.push(<div className="config-field" key={path}>
        <div><strong>{label(key)}</strong> <code>{key}</code> {modified && <small>Modified</small>}
          {note && <p>{note}</p>}
          {spec?.defaultValue !== undefined && <div>Default <code>{JSON.stringify(spec.defaultValue)}</code> {modified &&
            <button title="Reset to Default" onClick={() => change(spec.defaultValue)}>Reset</button>}</div>}
        </div>
        <Control name={path} value={value} change={change} spec={spec} />
      </div>);
    }
    return rows;
  }
  if (!parsed.ok) return <p className="visual-config">{parsed.reason}</p>;
  const rows = render(parsed.nodes);
  return <div className="visual-config">
    <div className="config-tools">
      <input type="search" aria-label="Filter settings" placeholder="Filter settings..." value={filter}
        onChange={event => { setFilter(event.target.value); expand(true); }} />
      {!!specs?.length && <label><input type="checkbox" checked={modifiedOnly}
        onChange={event => { setModifiedOnly(event.target.checked); expand(true); }} /> Modified Only</label>}
      <button onClick={() => expand(true)}>Expand All</button>
      <button onClick={() => expand(false)}>Collapse All</button>
    </div>
    {parsed.comment && <p>{parsed.comment}</p>}
    {error && <p role="alert">{error}</p>}
    {rows.length ? rows : <p>No matching settings.</p>}
  </div>;
}
