import { useEffect, useRef } from "react";
import { autocompletion, completionKeymap, type Completion, type CompletionContext } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { bracketMatching, indentOnInput, syntaxTree } from "@codemirror/language";
import { EditorState, Prec } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import type { ItemEntry, TagEntry } from "@lodestone/protocol";
import { getJson } from "./compare";

async function minecraftCompletion(context: CompletionContext) {
  const match = context.matchBefore(/(?:#[a-z0-9_:.\-/]*|[a-z0-9_:.\-/]+)/);
  const from = match?.from ?? context.pos;
  const line = context.state.doc.lineAt(from);
  const before = context.state.sliceDoc(line.from, from);
  const inString = /["']$/.test(before);
  if (!inString || (!match && !context.explicit)) return null;
  const input = match?.text ?? "";
  const tag = input.startsWith("#");
  const type = /(?:["']type["']|\btype)\s*:\s*["']$/.test(before);
  const tagValue = /(?:["']tag["']|\btag)\s*:\s*["']$/.test(before);
  const controller = new AbortController();
  context.addEventListener("abort", () => controller.abort(), { onDocChange: true });

  const q = tag ? input.slice(1) : input;
  const registry = type ? "recipe-types" : tag || tagValue ? "tags" : "items";
  const params = new URLSearchParams({ q, limit: "40" });
  if (registry !== "recipe-types") params.set("completion", "true");
  let entries: (ItemEntry | TagEntry | string)[];
  try {
    ({ entries } = await getJson<{ entries: typeof entries }>(`/api/registry/${registry}?${params}`, controller.signal));
  } catch {
    return null;
  }
  const options = new Map<string, Completion>();
  for (const entry of entries) {
    const id = typeof entry === "string" ? entry : entry.id;
    const label = tag ? `#${id}` : id;
    options.set(label, { label, detail: typeof entry === "object" && "name" in entry ? entry.name : undefined });
  }
  return { from, options: [...options.values()] };
}

const scriptFile = /\.[cm]?[jt]s$/i;
const kubeJsApi = [
  "ServerEvents.recipes", "ServerEvents.tags", "ServerEvents.lootTables", "StartupEvents.registry",
  "ItemEvents.modifyTooltips", "event.remove", "event.shaped", "event.shapeless", "event.smelting",
  "event.blasting", "event.smoking", "event.smithing", "event.stonecutting", "event.replaceInput",
  "event.replaceOutput", "event.add", "Text.of", "Text.gray", "Text.gold", "Ingredient.of", "Item.of",
].map((label) => ({ label, type: "function" }));

function kubeJsCompletion(context: CompletionContext) {
  let node = syntaxTree(context.state).resolveInner(context.pos, -1);
  while (node) {
    if (/String|TemplateString|Comment|RegExp/.test(node.name)) return null;
    if (!node.parent) break;
    node = node.parent;
  }
  const match = context.matchBefore(/[\w$]+(?:\.[\w$]*)?$/);
  if (!match && !context.explicit) return null;
  return { from: match?.from ?? context.pos, options: kubeJsApi };
}

export default function CodeEditor({ name, content, onChange, onSave, jumpLine, jumpSeq, appendSnippet }: {
  jumpLine?: number;
  jumpSeq?: number;
  appendSnippet?: { text: string; seq: number };
  name: string;
  content: string;
  onChange?: (text: string) => void;
  onSave?: (text: string) => void;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const callbacks = useRef({ onChange, onSave });
  callbacks.current = { onChange, onSave };
  const editable = !!onChange;
  const inserted = useRef<number>(undefined);

  useEffect(() => {
    if (!parent.current) return;
    const language = /\.[cm]?ts$/i.test(name) ? javascript({ typescript: true }) : /\.[cm]?js$/i.test(name) ? javascript() : /\.json$/i.test(name) ? json() : [];
    const view = new EditorView({
      parent: parent.current,
      state: EditorState.create({
        doc: content,
        extensions: [
          language, oneDark, lineNumbers(), highlightActiveLine(), bracketMatching(), indentOnInput(),
          EditorState.lineSeparator.of(content.includes("\r\n") ? "\r\n" : "\n"),
          EditorState.readOnly.of(!editable), EditorView.contentAttributes.of({ "aria-label": name }),
          EditorView.updateListener.of(({ docChanged, state }) => {
            if (docChanged) callbacks.current.onChange?.(state.sliceDoc());
          }),
          ...(editable ? [
            history(), autocompletion({ override: scriptFile.test(name) ? [minecraftCompletion, kubeJsCompletion] : [minecraftCompletion] }),
            keymap.of([...completionKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
            Prec.highest(keymap.of([{ key: "Mod-s", run: (editor) => {
              callbacks.current.onSave?.(editor.state.sliceDoc());
              return true;
            } }])),
          ] : []),
        ],
      }),
    });
    viewRef.current = view;
    return () => { viewRef.current = null; view.destroy(); };
  }, [name, editable]);

  useEffect(() => {
    const view = viewRef.current;
    if (!editable && view && view.state.sliceDoc() !== content) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: content } });
    }
  }, [content, editable]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || jumpLine === undefined || !Number.isFinite(jumpLine)) return;
    const line = view.state.doc.line(Math.min(view.state.doc.lines, Math.max(1, Math.trunc(jumpLine))));
    view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
  }, [jumpLine, jumpSeq, name, editable]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !editable || !appendSnippet || inserted.current === appendSnippet.seq) return;
    inserted.current = appendSnippet.seq;
    const { doc, lineBreak } = view.state;
    const padding = doc.length ? lineBreak.repeat(doc.line(doc.lines).length ? 2 : 1) : "";
    const snippet = appendSnippet.text.replaceAll("\n", lineBreak);
    const anchor = doc.length + padding.length / lineBreak.length;
    view.dispatch({
      changes: { from: doc.length, insert: padding + snippet + lineBreak },
      selection: { anchor },
      effects: EditorView.scrollIntoView(anchor, { y: "center" }),
    });
    view.focus();
  }, [appendSnippet, editable]);

  return <div className="code-editor" ref={parent} />;
}
