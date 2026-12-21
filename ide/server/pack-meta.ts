import { join } from "node:path";
import { PROGRESSION_EXCLUDED_ITEMS, PROGRESSION_STAGES, type PackNoteEntry, type ProgressionMilestone, type ProgressionStage } from "@lodestone/protocol";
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
  const path = pathFor(packPath);
  writeJson(path, { ...object(readJson(path)), notes });
  return note;
}

function isStage(value: unknown): value is ProgressionStage {
  return PROGRESSION_STAGES.some((stage) => stage === value);
}

function isEquipmentTierId(id: string) {
  return id.length <= 300 && /^[a-z0-9_.-]+:[a-z0-9_/.-]+$/.test(id);
}

export function loadEquipmentStages(packPath: string | null): Record<string, ProgressionStage> {
  const { equipmentStages } = object(readJson(pathFor(packPath)));
  const entries = Object.entries(object(equipmentStages));
  return Object.fromEntries(entries.filter((entry): entry is [string, ProgressionStage] =>
    isEquipmentTierId(entry[0]) && isStage(entry[1])));
}

export function saveEquipmentStage(packPath: string | null, value: unknown, hasTier: (id: string) => boolean) {
  const { tierId, stage } = object(value);
  if (typeof tierId !== "string" || !isEquipmentTierId(tierId) || (stage !== null && !isStage(stage)) || !hasTier(tierId)) {
    throw new Error("Choose an equipment tier and a valid stage.");
  }
  const path = pathFor(packPath);
  const equipmentStages = loadEquipmentStages(packPath);
  if (stage === null) delete equipmentStages[tierId];
  else equipmentStages[tierId] = stage;
  writeJson(path, { ...object(readJson(path)), equipmentStages });
}

function parseMilestone(value: unknown): ProgressionMilestone | undefined {
  const { itemId, tierName, order, stage } = object(value);
  const id = string(itemId);
  const label = string(tierName);
  if (!id || id.length > 300 || !/^[a-z0-9_.-]+:[a-z0-9_/.-]+$/.test(id) ||
      PROGRESSION_EXCLUDED_ITEMS.has(id) || !label || label.length > 80 ||
      typeof order !== "number" || !Number.isSafeInteger(order) || order < 0) return;
  return { itemId: id, tierName: label, order, stage: isStage(stage) ? stage : undefined };
}

export function loadMilestones(packPath: string | null): ProgressionMilestone[] {
  const { milestones } = object(readJson(pathFor(packPath)));
  return Array.isArray(milestones)
    ? milestones.flatMap((value) => parseMilestone(value) ?? []).sort((a, b) => a.order - b.order)
    : [];
}

export function saveMilestone(packPath: string | null, value: unknown, hasItem: (id: string) => boolean) {
  const body = object(value);
  const itemId = string(body.itemId);
  const entry = parseMilestone(body);
  if (!itemId || (body.action !== "unpin" && (body.action !== "pin" || !entry || (body.stage !== undefined && !isStage(body.stage)) || !hasItem(itemId)))) {
    throw new Error("Choose an item, a tier name of up to 80 characters, and a valid order.");
  }
  const milestones = loadMilestones(packPath).filter((saved) => saved.itemId !== itemId);
  if (body.action === "pin" && entry) milestones.push(entry);
  milestones.sort((a, b) => a.order - b.order);
  const path = pathFor(packPath);
  writeJson(path, { ...object(readJson(path)), milestones });
  return milestones;
}
