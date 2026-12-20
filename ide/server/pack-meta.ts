import { join } from "node:path";
import type { PackNoteEntry } from "@lodestone/protocol";
import { dataDir, object, readJson, string, writeJson } from "./local-json";

function pathFor(packPath: string | null) {
  return join(packPath ? join(packPath, ".lodestone") : dataDir, "pack-meta.json");
}

function parseNote(value: unknown): PackNoteEntry | undefined {
  const { targetId, kind, tags, note, updatedAt } = object(value);
  const id = string(targetId);
  if (!id || id.length > 300 || (kind !== "mod" && kind !== "item" && kind !== "recipe" && kind !== "tag") ||
      !Array.isArray(tags) || tags.length > 30 || tags.some((tag) => typeof tag !== "string" || tag.length > 40) ||
      typeof note !== "string" || note.length > 4000) return;
  return { targetId: id, kind, tags: [...new Set(tags.map((tag: string) => tag.trim()).filter(Boolean))],
    note, updatedAt: typeof updatedAt === "string" ? updatedAt : new Date().toISOString() };
}

export function loadNotes(packPath: string | null) {
  const notes = object(readJson(pathFor(packPath))).notes;
  return Array.isArray(notes) ? notes.flatMap((value) => parseNote(value) ?? []) : [];
}

export function saveNote(packPath: string | null, value: unknown) {
  const note = parseNote({ ...object(value), updatedAt: new Date().toISOString() });
  if (!note) throw new Error("Enter a valid target, up to 30 tags, and a note of up to 4000 characters.");
  const notes = loadNotes(packPath).filter(({ targetId, kind }) => targetId !== note.targetId || kind !== note.kind);
  if (note.note || note.tags.length) notes.push(note);
  writeJson(pathFor(packPath), { notes });
  return note;
}
