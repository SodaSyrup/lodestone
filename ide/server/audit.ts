import type { ModAuditEntry, ModEntry, PackNoteEntry, PakkuSummary, Snapshot } from "@lodestone/protocol";
import { normalizeModId as normalize } from "./pakku";

function dependencyId(dependency: ModEntry["dependencies"] extends (infer T)[] | undefined ? T : never): string | undefined {
  const value = dependency as { id?: string; modId?: string };
  return value.id ?? value.modId;
}

function dependencyRequired(dependency: ModEntry["dependencies"] extends (infer T)[] | undefined ? T : never): boolean {
  const value = dependency as { required?: boolean; mandatory?: boolean };
  return (value.required ?? value.mandatory) !== false;
}

export function modAudit(snapshot: Snapshot, pakku: PakkuSummary, notes: PackNoteEntry[]): ModAuditEntry[] {
  const mods = new Map<string, ModEntry>();
  const aliases = new Map<string, string>();
  for (const mod of snapshot.mods ?? []) {
    if (!mod?.id) continue;
    const normalizedDeps = (mod.dependencies ?? [])
      .map((dep) => {
        const id = dependencyId(dep);
        return id ? { id, required: dependencyRequired(dep) } : undefined;
      })
      .filter((dep): dep is NonNullable<typeof dep> => dep !== undefined);
    mods.set(mod.id, { ...mod, name: mod.name || mod.id, dependencies: normalizedDeps });
    aliases.set(normalize(mod.id), mod.id);
  }
  const references = new Map<string, number>();
  function reference(ids: (string | undefined)[]) {
    const namespaces = new Set(ids.flatMap((id) => id?.includes(":") ? [id.replace(/^#/, "").split(":")[0]] : []));
    for (const namespace of namespaces) references.set(namespace, (references.get(namespace) ?? 0) + 1);
  }
  for (const item of snapshot.items) reference([item.id, item.modId && `${item.modId}:`]);
  for (const block of snapshot.blocks ?? []) reference([block.id, block.modId && `${block.modId}:`]);
  for (const table of snapshot.lootTables ?? []) reference([table.id, ...table.itemIds]);
  for (const entries of Object.values(snapshot.worldgen ?? {})) {
    for (const id of entries) reference([id]);
  }
  for (const tag of snapshot.tags) reference([tag.id, ...tag.entries]);
  for (const recipe of snapshot.recipes) {
    const inputs = [...recipe.ingredients, ...(recipe.grid?.filter((slot) => slot !== null) ?? [])];
    reference([recipe.id, recipe.type, recipe.result?.item, ...inputs.map((input) => "item" in input ? input.item : input.tag)]);
  }
  const projectsByMod = new Map<string, PakkuSummary["mods"][number]>();
  for (const project of pakku.mods) {
    const id = aliases.get(normalize(project.id)) ?? project.id;
    aliases.set(normalize(project.id), id);
    projectsByMod.set(id, project);
    const existing = mods.get(id);
    const dependencies = new Map((existing?.dependencies ?? []).map((dependency) => [dependency.id, dependency]));
    for (const dependency of project.dependencies ?? []) {
      dependencies.set(dependency, { ...dependencies.get(dependency), id: dependency, required: true });
    }
    mods.set(id, { ...existing, id, name: existing?.name ?? project.name ?? id, isLibrary: existing?.isLibrary,
      version: existing?.version ?? project.version, side: project.side ?? existing?.side, source: project.source ?? existing?.source,
      dependencies: [...dependencies.values()] });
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
    const depId = dependencyId(dependency);
    if (!depId) continue;
    const id = aliases.get(normalize(depId)) ?? depId;
    if (id === mod.id || !dependencyRequired(dependency)) continue;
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
    const project = projectsByMod.get(mod.id);
    return { mod, pakkuProjectId: project?.id, updateStrategy: project?.updateStrategy, customTags, note: note?.note ?? "", side: mod.side, source: mod.source, requiredBy: dependents,
      isLibrary, isOrphanLibrary: isLibrary && !dependents.length && !referencedByRegistries, referencedByRegistries };
  });
}
