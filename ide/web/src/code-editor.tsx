import { useEffect, useRef } from "react";
import { autocompletion, completionKeymap, type Completion, type CompletionContext } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { bracketMatching, indentOnInput } from "@codemirror/language";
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

export default function CodeEditor({ name, content, onChange, onSave }: {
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
  const initial = useRef(content);

  useEffect(() => {
    if (!parent.current) return;
    const language = /\.[cm]?ts$/i.test(name) ? javascript({ typescript: true }) : /\.[cm]?js$/i.test(name) ? javascript() : /\.json$/i.test(name) ? json() : [];
    const view = new EditorView({
      parent: parent.current,
      state: EditorState.create({
        doc: initial.current,
        extensions: [
          language, oneDark, lineNumbers(), highlightActiveLine(), bracketMatching(), indentOnInput(),
          EditorState.lineSeparator.of(initial.current.includes("\r\n") ? "\r\n" : "\n"),
          EditorState.readOnly.of(!editable), EditorView.contentAttributes.of({ "aria-label": name }),
          EditorView.updateListener.of(({ docChanged, state }) => {
            if (docChanged) callbacks.current.onChange?.(state.sliceDoc());
          }),
          ...(editable ? [
            history(), autocompletion({ override: [minecraftCompletion] }),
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

  return <div className="code-editor" ref={parent} />;
}
