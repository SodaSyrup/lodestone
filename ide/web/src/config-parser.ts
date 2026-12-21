export type ConfigFieldType = "boolean" | "number" | "string" | "array" | "object";
export interface ConfigNode {
  key: string;
  path: string;
  type: ConfigFieldType;
  value: unknown;
  comment?: string;
  children?: ConfigNode[];
}

type Format = "toml" | "json" | "json5" | "properties" | "yaml";
type Result = { ok: true; format: Format; comment?: string; nodes: ConfigNode[] } | { ok: false; reason: string };
type Span = { start: number; end: number; indent?: string };
const numberPattern = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

function invalid(): never {
  throw new Error("Unsupported or incomplete config syntax. Edit this file in Raw mode.");
}

function scalar(text: string, format: Format): unknown {
  if (/^(true|false)$/i.test(text)) return text.toLowerCase() === "true";
  if (numberPattern.test(text) && Number.isFinite(Number(text))) {
    if (Number.isInteger(Number(text)) && !Number.isSafeInteger(Number(text))) invalid();
    return Number(text);
  }
  if (format === "properties") return text.replace(/\\(u[\da-fA-F]{4}|.)/g, (_, c: string) =>
    c.length === 5 ? String.fromCharCode(parseInt(c.slice(1), 16)) : ({ n: "\n", t: "\t", r: "\r", f: "\f" }[c] ?? c));
  if (text.startsWith('"')) return JSON.parse(text);
  if (text.startsWith("'") && text.endsWith("'")) {
    const body = text.slice(1, -1);
    if (format === "yaml") return body.replaceAll("''", "'");
    if (format === "toml") return body;
    return JSON.parse('"' + body.replace(/\\.|"/g, token => token === "\\'" ? "'" : token === '"' ? '\\"' : token) + '"');
  }
  if (format === "yaml" && !/^[&*!|>{[\]@%'`]|:\s|^(?:null|~)$/i.test(text)) return text;
  return invalid();
}

// Read a JSON-like value without evaluating expressions. TOML arrays use the same delimiters.
function readValue(source: string, format: Format, comments: Map<string, string>, spans: Map<string, Span>) {
  const json = format === "json" || format === "json5";
  let pos = 0;
  function skip() {
    const notes: string[] = [];
    while (pos < source.length) {
      const match = /^(\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)/.exec(source.slice(pos));
      if (!match) break;
      if (match[0].startsWith("/")) notes.push(match[0].replace(/^\/[/ *]|\*\/$/g, "").trim());
      pos += match[0].length;
    }
    return notes.join("\n");
  }
  function token(pattern: RegExp) {
    const match = pattern.exec(source.slice(pos)) ?? invalid();
    pos += match[0].length;
    return match[0];
  }
  function quoted() {
    return scalar(token(/^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/), format) as string;
  }
  function value(path: string): unknown {
    skip();
    const start = pos;
    const c = source[pos];
    let result: unknown;
    if (c === "{" || c === "[") {
      const array: unknown[] = [];
      const object = Object.create(null);
      const end = c === "[" ? "]" : "}";
      pos++;
      let note = skip();
      let description = "";
      while (source[pos] !== end) {
        if (c === "[") array.push(value(path + "." + array.length));
        else {
          const key = /["']/.test(source[pos]) ? quoted() : token(/^[\w$-]+/);
          if (Object.hasOwn(object, key)) invalid();
          skip();
          if (source[pos++] !== ":") invalid();
          const child = path ? path + "." + key : key;
          const entry = value(child);
          object[key] = entry;
          if (json && typeof entry === "string" && /^(_+comment|\/\/|#|comment($|[_.\-\s]))/i.test(key)) {
            description = [description, note, entry].filter(Boolean).join("\n");
            spans.delete(child);
          } else {
            const text = [description, note, comments.get(child)].filter(Boolean).join("\n");
            if (text) comments.set(child, text);
            description = "";
          }
        }
        skip();
        if (source[pos] === end) break;
        if (source[pos++] !== ",") invalid();
        note = skip();
      }
      pos++;
      if (description) comments.set(path, description);
      result = c === "[" ? array : object;
    } else result = c === '"' || c === "'" ? quoted() : scalar(token(/^[\w.+-]+/), format);
    if (spans.has(path)) invalid();
    spans.set(path, { start, end: pos });
    return result;
  }
  const result = value("");
  skip();
  if (pos !== source.length) invalid();
  return result;
}

function uncomment(line: string, yaml = false) {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (quote === '"' && c === "\\") i++;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "#" && (!yaml || !i || /\s/.test(line[i - 1]))) return line.slice(0, i).trimEnd();
  }
  return line.trimEnd();
}

function documentData(filename: string, content: string) {
  const ext = filename.split(".").pop()?.toLowerCase();
  const format = ext === "cfg" ? "properties" : ext === "yml" ? "yaml" : ext;
  if (format !== "json" && format !== "json5" && format !== "yaml" && format !== "toml" && format !== "properties") invalid();
  const comments = new Map<string, string>();
  const spans = new Map<string, Span>();
  const tables = new Map<string, number>([["", 0]]);
  const json = format === "json" || format === "json5";
  const root = json ? readValue(content, format, comments, spans) : Object.create(null);
  if (!root || typeof root !== "object" || Array.isArray(root)) invalid();
  let parent = root;
  let section = "";
  let notes: string[] = [];
  const lines = json ? [] : [...content.matchAll(/[^\n]+/g)];
  const stack = [{ indent: -1, object: root, path: "" }];
  for (let i = 0; !json && i < lines.length; i++) {
    const line = lines[i][0].replace(/\r$/, "");
    const offset = lines[i].index!;
    const properties = format === "properties";
    if (!line.trim()) continue;
    if (/^\s*#/.test(line) || properties && /^\s*!/.test(line)) {
      notes.push(line.trim().slice(1).trim());
      continue;
    }
    let body = properties ? line : uncomment(line, format === "yaml");
    if (format === "toml" && body.trimStart().startsWith("[")) {
      const header = /^\s*\[([^\[\]]+)\]$/.exec(body) ?? invalid();
      parent = root;
      const parts = header[1].split(".").map(part => part.trim().replace(/^(['"])(.*)\1$/, "$2"));
      section = parts.join(".");
      if (tables.has(section)) invalid();
      tables.set(section, offset + line.length);
      for (const key of parts) {
        parent = parent[key] ??= Object.create(null);
        if (typeof parent !== "object" || Array.isArray(parent)) invalid();
      }
      comments.set(section, notes.join("\n"));
      notes = [];
      continue;
    }
    let indent = body.length - body.trimStart().length;
    if (format === "yaml") {
      if (/^ *\t/.test(body)) invalid();
      while (stack.at(-1)!.indent >= indent) stack.pop();
      const frame = stack.at(-1)!;
      parent = frame.object;
      section = frame.path;
      if (Array.isArray(parent) && !body.trimStart().startsWith("- ")) invalid();
      if (body.trimStart().startsWith("- ")) {
        if (!section || !/^\s*- +[\w.-]+:(?: |$)/.test(body)) invalid();
        if (!Array.isArray(parent)) invalid();
        const key = parent.length;
        parent = parent[key] = Object.create(null);
        section += "." + key;
        stack.push({ indent, object: parent, path: section });
        body = body.replace("-", " ");
        indent = body.length - body.trimStart().length;
      }
    }
    const pattern = properties ? /^\s*([^:=]+?)\s*[:=][ \t]*/ : format === "yaml"
      ? /^ *(?!<<)([\w.-]+):(?: +|$)/ : /^\s*("[^"]+"|'[^']+'|[\w-]+)\s*=\s*/;
    const match = pattern.exec(body) ?? invalid();
    const key = properties ? match[1] : match[1].replace(/^(['"])(.*)\1$/, "$2");
    const path = section ? section + "." + key : key;
    if (Object.hasOwn(parent, key) || spans.has(path)) invalid();
    comments.set(path, notes.join("\n"));
    notes = [];
    let raw = body.slice(match[0].length);
    let start = offset + match[0].length;
    let end = offset + body.length;
    let listIndent: string | undefined;
    if (format === "yaml" && (!raw || raw === "[]")) {
      const items: unknown[] = [];
      listIndent = " ".repeat(indent + 2);
      while (!raw && i + 1 < lines.length) {
        const next = uncomment(lines[i + 1][0], true);
        const item = /^( *)- +(.+)$/.exec(next);
        if (!item || item[1].length < indent || /^[\w.-]+:(?: |$)/.test(item[2])) break;
        listIndent = item[1];
        items.push(scalar(item[2], format));
        end = lines[++i].index! + next.length;
      }
      if (!items.length && !raw) {
        let j = i + 1;
        while (j < lines.length && /^\s*(?:#|$)/.test(lines[j][0])) j++;
        const following = lines[j];
        if (!following || following[0].search(/\S/) <= indent) invalid();
        parent[key] = /^ *- /.test(following[0]) ? [] : Object.create(null);
        stack.push({ indent, object: parent[key], path });
        continue;
      }
      start = offset + body.indexOf(":") + 1;
      parent[key] = items;
    } else if (format === "toml" && raw.startsWith("[")) {
      while (!raw.endsWith("]")) {
        if (++i >= lines.length) invalid();
        const next = uncomment(lines[i][0]);
        raw += "\n" + next;
        end = lines[i].index! + next.length;
      }
      const positions = new Map<string, Span>();
      // Mask comments without moving offsets inside multiline arrays.
      const masked = content.slice(start, end).replace(/[^\n]+/g, line => uncomment(line).padEnd(line.length));
      parent[key] = readValue(masked, format, new Map(), positions);
      for (const [suffix, item] of positions) {
        if (suffix) spans.set(path + suffix, { start: start + item.start, end: start + item.end });
      }
    } else {
      if (properties && /\\$/.test(raw)) invalid();
      parent[key] = scalar(raw, format);
    }
    spans.set(path, { start, end, indent: listIndent });
    tables.set(section, end);
  }

  function tree(object: object, prefix = ""): ConfigNode[] {
    return Object.entries(object).flatMap(([key, value]) => {
      const path = prefix ? prefix + "." + key : key;
      if (json && !spans.has(path)) return [];
      const type = Array.isArray(value) ? "array" : typeof value as ConfigFieldType;
      const nested = type === "object" || type === "array" && value.some((v: unknown) => typeof v === "object");
      return { key, path, value, type, comment: comments.get(path), children: nested ? tree(value, path) : undefined };
    });
  }
  return { format: format as Format, nodes: tree(root), comment: comments.get(""), spans, tables, root };
}

export function parseConfigDocument(filename: string, content: string): Result {
  try {
    const { format, nodes, comment } = documentData(filename, content);
    return { ok: true, format, nodes, comment };
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }
}

export function applyConfigChange(filename: string, content: string, path: string, nextValue: unknown): string {
  const { format, spans, tables } = documentData(filename, content);
  const span = spans.get(path);
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  let text = JSON.stringify(nextValue);
  if (!span) {
    if (format !== "toml" || !/^[\w-]+(?:\.[\w-]+)*$/.test(path)) invalid();
    const parts = path.split(".");
    const key = parts.pop();
    const section = parts.join(".");
    const at = tables.get(section);
    if (at === undefined) return content + newline + "[" + section + "]" + newline + key + " = " + text + newline;
    const insert = at === 0 ? 0 : content.indexOf("\n", at);
    return insert < 0 ? content + newline + key + " = " + text :
      content.slice(0, insert ? insert + 1 : 0) + key + " = " + text + newline + content.slice(insert ? insert + 1 : 0);
  }
  if (format === "toml" && Array.isArray(nextValue)) {
    const source = content.slice(span.start, span.end);
    const positions = new Map<string, Span>();
    const masked = source.replace(/[^\n]+/g, line => uncomment(line).padEnd(line.length));
    const previous = readValue(masked, format, new Map(), positions) as unknown[];
    text = source;
    if (nextValue.length > previous.length) {
      const last = positions.get("." + (previous.length - 1))?.end ?? 1;
      const extra = nextValue.slice(previous.length).map(item => JSON.stringify(item)).join(", ");
      text = text.slice(0, last) + (previous.length ? ", " : "") + extra + text.slice(last);
    }
    for (let i = previous.length - 1; i >= 0; i--) {
      const { start, end } = positions.get("." + i)!;
      if (i >= nextValue.length) {
        const comma = masked.indexOf(",", end);
        if (comma >= 0) text = text.slice(0, comma) + text.slice(comma + 1);
        text = text.slice(0, start) + text.slice(end);
      } else if (JSON.stringify(previous[i]) !== JSON.stringify(nextValue[i])) {
        text = text.slice(0, start) + JSON.stringify(nextValue[i]) + text.slice(end);
      }
    }
  }
  if (format === "properties") text = JSON.stringify(String(nextValue)).slice(1, -1).replaceAll('\\"', '"').replace(/^ /, "\\ ");
  if (format === "yaml" && Array.isArray(nextValue)) {
    text = nextValue.length ? nextValue.map(item => newline + span.indent + "- " + JSON.stringify(item)).join("") : " []";
  }
  const updated = content.slice(0, span.start) + text + content.slice(span.end);
  return updated;
}
