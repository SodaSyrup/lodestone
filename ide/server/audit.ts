import type { ModAuditEntry, ModEntry, PackNoteEntry, PakkuSummary, Snapshot } from "@lodestone/protocol";

const normalize = (id: string) => id.toLowerCase().replace(/[-_]/g, "");

export function modAudit(snapshot: Snapshot, pakku: PakkuSummary, notes: PackNoteEntry[]): ModAuditEntry[] {
  const mods = new Map<string, ModEntry>();
  const aliases = new Map<string, string>();
  for (const mod of snapshot.mods ?? []) {
    mods.set(mod.id, mod);
    aliases.set(normalize(mod.id), mod.id);
  }
  const references = new Map<string, number>();
  function reference(ids: (string | undefined)[]) {
    const namespaces = new Set(ids.flatMap((id) => id?.includes(":") ? [id.replace(/^#/, "").split(":")[0]] : []));
    for (const namespace of namespaces) references.set(namespace, (references.get(namespace) ?? 0) + 1);
  }
  for (const item of snapshot.items) reference([item.id, item.modId && `${item.modId}:`]);
  for (const tag of snapshot.tags) reference([tag.id, ...tag.entries]);
  for (const recipe of snapshot.recipes) {
    const inputs = recipe.grid?.filter((slot) => slot !== null) ?? recipe.ingredients;
    reference([recipe.id, recipe.type, recipe.result.item, ...inputs.map((input) => "item" in input ? input.item : input.tag)]);
  }
  for (const project of pakku.mods) {
    const id = aliases.get(normalize(project.id)) ?? project.id;
    aliases.set(normalize(project.id), id);
    const existing = mods.get(id);
    mods.set(id, { id, name: existing?.name ?? project.name ?? id, isLibrary: existing?.isLibrary,
      version: existing?.version ?? project.version, side: project.side ?? existing?.side, source: project.source ?? existing?.source,
      dependencies: [...(existing?.dependencies ?? []), ...(project.dependencies ?? []).map((id) => ({ id }))] });
  }
  for (const id of references.keys()) {
    if (!mods.has(id) && !aliases.has(normalize(id)) && id !== "c") mods.set(id, { id, name: id });
  }
  const namespaceCounts = new Map<string, number>();
  for (const [namespace, count] of references) {
    const id = aliases.get(normalize(namespace)) ?? namespace;
    namespaceCounts.set(id, (namespaceCounts.get(id) ?? 0) + count);
  }
  const requiredBy = new Map<string, Set<string>>();
  for (const mod of mods.values()) for (const dependency of mod.dependencies ?? []) {
    const id = aliases.get(normalize(dependency.id)) ?? dependency.id;
    if (id === mod.id || dependency.required === false) continue;
    const dependents = requiredBy.get(id) ?? new Set<string>();
    dependents.add(mod.id);
    requiredBy.set(id, dependents);
  }
  const noteById = new Map(notes.filter(({ kind }) => kind === "mod").map((note) => [note.targetId, note]));
  return [...mods.values()].sort((a, b) => a.name.localeCompare(b.name)).map((mod) => {
    const note = noteById.get(mod.id);
    const customTags = note?.tags ?? [];
    const isLibrary = mod.isLibrary === true || customTags.some((tag) => tag.toLowerCase() === "library");
    const dependents = [...(requiredBy.get(mod.id) ?? [])].sort();
    const referencedByRegistries = namespaceCounts.get(mod.id) ?? 0;
    return { mod, customTags, note: note?.note ?? "", side: mod.side, source: mod.source, requiredBy: dependents,
      isLibrary, isOrphanLibrary: isLibrary && !dependents.length && !referencedByRegistries, referencedByRegistries };
  });
}
