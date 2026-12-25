import { Database } from "bun:sqlite";
import type {
  RegistryDetail,
  RegistryEntries,
  RegistryEntry,
  RegistryKind,
  Snapshot,
  SnapshotMetadata,
} from "@lodestone/protocol";

type SnapshotHeader = Omit<Snapshot, RegistryKind>;

const kinds = ["items", "tags", "recipes"] as const;

export const isSampleSnapshot = (id: string) => id.startsWith("sample-");

export function isRegistryKind(value: string): value is RegistryKind {
  return kinds.some((kind) => kind === value);
}

function decode<T>(row: { json: string }): T {
  return JSON.parse(row.json) as T;
}

function storageId(entry: RegistryEntry) {
  return "registry" in entry ? `${entry.id}|${entry.registry}` : entry.id;
}

function recipeInputs(recipe: RegistryEntries["recipes"]) {
  return recipe.grid?.filter((slot) => slot !== null) ?? recipe.ingredients;
}

function indexedText(entry: RegistryEntry): string {
  if ("name" in entry) return [entry.name, entry.modId, ...(entry.tooltip ?? [])].join(" ");
  if ("entries" in entry) return [entry.registry, ...entry.entries].join(" ");
  return [
    entry.type,
    entry.result?.item,
    ...recipeInputs(entry).map((ingredient) => "item" in ingredient ? ingredient.item : ingredient.tag),
  ].join(" ");
}

export class RegistryStore {
  private readonly db: Database;

  constructor(path: string, seeds: Snapshot[]) {
    this.db = new Database(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA journal_size_limit = 67108864; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS snapshots (
          id TEXT PRIMARY KEY, version_label TEXT, frozen INTEGER NOT NULL,
          parent_snapshot_id TEXT, captured_at TEXT NOT NULL, minecraft_version TEXT NOT NULL,
          loader TEXT, json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS active_snapshot (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          snapshot_id TEXT NOT NULL REFERENCES snapshots(id)
        );
      `);
      for (const kind of kinds) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS snapshot_${kind} (
          rowid INTEGER PRIMARY KEY, snapshot_id TEXT NOT NULL REFERENCES snapshots(id),
          id TEXT NOT NULL, json TEXT NOT NULL, UNIQUE (snapshot_id, id)
        )`);
        this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS snapshot_${kind}_fts USING fts5(id, terms)`);
      }
      this.db.exec(`CREATE INDEX IF NOT EXISTS snapshot_recipe_types
        ON snapshot_recipes (snapshot_id, json_extract(json, '$.type'))`);
      if (this.db.query("SELECT 1 FROM active_snapshot").get()) {
        for (const seed of seeds) {
          const { items: _i, tags: _t, recipes: _r, ...seedHeader } = seed;
          const header = this.header(seed.metadata.id);
          if (!header || JSON.stringify(header) !== JSON.stringify(seedHeader)) this.save(seed);
        }
        return;
      }
      for (const seed of seeds) this.save(seed);
      this.activate(seeds[seeds.length - 1].metadata.id);

      if (this.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'snapshot'").get()) {
        const row = this.db.query<{ json: string }, []>("SELECT json FROM snapshot WHERE id = 1").get();
        if (row) {
          const header = decode<SnapshotHeader>(row);
          const legacy = <K extends RegistryKind>(kind: K) => this.db
            .query<{ json: string }, []>(`SELECT json FROM ${kind} ORDER BY id`)
            .all().map(decode<RegistryEntries[K]>);
          this.save({
            ...header,
            items: legacy("items"), tags: legacy("tags"), recipes: legacy("recipes"),
          });
          if (header.metadata.id !== "sample-1") this.activate(header.metadata.id);
        }
      }
    }).immediate();
  }

  close() {
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    this.db.close();
  }

  get activeId(): string {
    return this.db.query<{ snapshot_id: string }, []>(
      "SELECT snapshot_id FROM active_snapshot WHERE singleton = 1",
    ).get()!.snapshot_id;
  }

  activate(id: string): boolean {
    if (!this.header(id)) return false;
    this.db.query(`INSERT INTO active_snapshot VALUES (1, ?)
      ON CONFLICT(singleton) DO UPDATE SET snapshot_id = excluded.snapshot_id`).run(id);
    return true;
  }

  updateActiveMetadata(metadata: Partial<Pick<SnapshotMetadata, "versionLabel" | "minecraftVersion" | "loader" | "parentSnapshotId">>) {
    const header = this.header();
    if (!header || header.metadata.frozen) return;
    Object.assign(header.metadata, metadata);
    this.db.query("UPDATE snapshots SET version_label = ?, loader = ?, parent_snapshot_id = ?, json = ? WHERE id = ?")
      .run(header.metadata.versionLabel ?? null, header.metadata.loader, header.metadata.parentSnapshotId ?? null, JSON.stringify(header), header.metadata.id);
  }

  startVersion(source: Snapshot, versionLabel: string, baseline?: Snapshot) {
    const { metadata } = source;
    const parentSnapshotId = baseline?.metadata.id ?? (metadata.frozen ? metadata.id : metadata.parentSnapshotId);
    this.db.transaction(() => {
      if (baseline) this.save(baseline);
      if (metadata.frozen) {
        this.save({ ...source, metadata: { ...metadata, id: crypto.randomUUID(),
          versionLabel, frozen: false, parentSnapshotId, capturedAt: new Date().toISOString() } }, true);
      } else {
        this.updateActiveMetadata({ versionLabel, parentSnapshotId });
      }
    })();
  }

  save(snapshot: Snapshot, activate = false) {
    const { items, tags, recipes, ...header } = snapshot;
    const { metadata } = header;
    this.db.transaction(() => {
      this.db.query(`INSERT INTO snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET version_label = excluded.version_label,
          frozen = excluded.frozen, parent_snapshot_id = excluded.parent_snapshot_id,
          captured_at = excluded.captured_at, minecraft_version = excluded.minecraft_version,
          loader = excluded.loader, json = excluded.json`).run(
        metadata.id, metadata.versionLabel ?? null, Number(metadata.frozen ?? false),
        metadata.parentSnapshotId ?? null, metadata.capturedAt, metadata.minecraftVersion,
        metadata.loader, JSON.stringify(header),
      );
      for (const kind of kinds) {
        const table = `snapshot_${kind}`;
        this.db.query(`DELETE FROM ${table}_fts WHERE rowid IN (SELECT rowid FROM ${table} WHERE snapshot_id = ?)`)
          .run(metadata.id);
        this.db.query(`DELETE FROM ${table} WHERE snapshot_id = ?`).run(metadata.id);
        const insert = this.db.query(`INSERT INTO ${table} (snapshot_id, id, json) VALUES (?, ?, ?)`);
        const index = this.db.query(`INSERT INTO ${table}_fts (rowid, id, terms) VALUES (?, ?, ?)`);
        for (const entry of { items, tags, recipes }[kind]) {
          const { lastInsertRowid } = insert.run(metadata.id, storageId(entry), JSON.stringify(entry));
          index.run(lastInsertRowid, entry.id, indexedText(entry));
        }
      }
      if (activate) this.activate(metadata.id);
    })();
  }

  snapshots(includeSamples = true): SnapshotMetadata[] {
    return this.db.query<{ json: string }, []>("SELECT json FROM snapshots ORDER BY captured_at DESC, id")
      .all().map((row) => decode<SnapshotHeader>(row).metadata)
      .filter(({ id }) => includeSamples || !isSampleSnapshot(id));
  }

  header(id = this.activeId): SnapshotHeader | undefined {
    const row = this.db.query<{ json: string }, [string]>("SELECT json FROM snapshots WHERE id = ?").get(id);
    return row ? decode(row) : undefined;
  }

  snapshot(id = this.activeId): Snapshot | undefined {
    const header = this.header(id);
    if (!header) return;
    return {
      ...header,
      items: this.list("items", id),
      tags: this.list("tags", id),
      recipes: this.list("recipes", id),
    };
  }

  list<K extends RegistryKind>(kind: K, id = this.activeId): RegistryEntries[K][] {
    return this.db.query<{ json: string }, [string]>(`SELECT json FROM snapshot_${kind} WHERE snapshot_id = ? ORDER BY id`)
      .all(id).map(decode<RegistryEntries[K]>);
  }

  search(kind: RegistryKind, query: string, limit: number, offset: number): RegistryEntry[] {
    const table = `snapshot_${kind}`;
    const id = this.activeId;
    const tokens = query.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
    if (!tokens.length) {
      return this.db.query<{ json: string }, [string, number, number]>(
        `SELECT json FROM ${table} WHERE snapshot_id = ? ORDER BY id LIMIT ? OFFSET ?`,
      ).all(id, limit, offset).map(decode<RegistryEntry>);
    }
    const match = tokens.map((token) => `"${token}"*`).join(" AND ");
    return this.db.query<{ json: string }, [string, string, number, number]>(
      `SELECT entries.json FROM ${table}_fts
       JOIN ${table} AS entries ON entries.rowid = ${table}_fts.rowid
       WHERE ${table}_fts MATCH ? AND entries.snapshot_id = ? ORDER BY rank, entries.id LIMIT ? OFFSET ?`,
    ).all(match, id, limit, offset).map(decode<RegistryEntry>);
  }

  complete(kind: "items" | "tags", prefix: string, limit: number): RegistryEntry[] {
    const table = `snapshot_${kind}`;
    const registry = kind === "tags" ? "AND json_extract(json, '$.registry') = 'minecraft:item'" : "";
    const query = this.db.query<{ json: string }, [string, string, string, number]>(`
      SELECT json FROM ${table} WHERE snapshot_id = ? AND id >= ? AND id < ? ${registry} ORDER BY id LIMIT ?
    `);
    const exact = query.all(this.activeId, prefix, prefix + "\uffff", limit).map(decode<RegistryEntry>);
    if (exact.length === limit || prefix.includes(":")) return exact;
    const fallback = this.search(kind, prefix, limit, 0).filter((entry) =>
      (!("registry" in entry) || entry.registry === "minecraft:item") && !exact.some(({ id }) => id === entry.id));
    return [...exact, ...fallback].slice(0, limit);
  }

  recipeTypes(prefix: string, limit: number): string[] {
    return this.db.query<{ type: string }, [string, string, string, number]>(`
      SELECT DISTINCT json_extract(json, '$.type') AS type
      FROM snapshot_recipes WHERE snapshot_id = ? AND type >= ? AND type < ?
      ORDER BY type LIMIT ?
    `).all(this.activeId, prefix, prefix + "\uffff", limit).map(({ type }) => type);
  }

  detail(kind: RegistryKind, id: string, registry?: string): RegistryDetail | undefined {
    const activeId = this.activeId;
    const find = this.db.query<{ json: string }, [string, string]>(
      `SELECT json FROM snapshot_${kind} WHERE snapshot_id = ? AND id = ?`,
    );
    const row = kind === "tags"
      ? find.get(activeId, `${id}|${registry ?? "minecraft:item"}`) ??
        (registry ? null : this.db.query<{ json: string }, [string, string]>(
          "SELECT json FROM snapshot_tags WHERE snapshot_id = ? AND substr(id, 1, instr(id, '|') - 1) = ? ORDER BY id LIMIT 1",
        ).get(activeId, id))
      : find.get(activeId, id);
    if (!row) return;

    const entry = decode<RegistryEntry>(row);
    const itemTags = this.list("tags").filter((tag) => tag.registry === "minecraft:item");
    const recipes = this.list("recipes");
    const items = this.list("items");

    if ("name" in entry) {
      const tags = itemTags.filter((tag) => tag.entries.includes(id));
      return {
        entry, items: [], tags,
        recipes: recipes.filter((recipe) => recipe.result?.item === id ||
          recipeInputs(recipe).some((ingredient) => "item" in ingredient
            ? ingredient.item === id
            : tags.some((tag) => tag.id === ingredient.tag))),
      };
    }
    if ("entries" in entry) {
      return {
        entry,
        items: entry.registry === "minecraft:item" ? items.filter((item) => entry.entries.includes(item.id)) : [],
        tags: [],
        recipes: entry.registry === "minecraft:item" ? recipes.filter((recipe) =>
          recipeInputs(recipe).some((ingredient) => "tag" in ingredient && ingredient.tag === id)) : [],
      };
    }
    return {
      entry,
      items: items.filter((item) => item.id === entry.result?.item ||
        recipeInputs(entry).some((ingredient) => "item" in ingredient && ingredient.item === item.id)),
      tags: itemTags.filter((tag) => recipeInputs(entry).some((ingredient) =>
        "tag" in ingredient && ingredient.tag === tag.id)),
      recipes: [],
    };
  }
}
