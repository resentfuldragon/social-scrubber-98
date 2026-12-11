import type { Collection, DatabaseSchema, Doc, DocumentDatabase, IndexValue, KeyValueStore } from './types.ts';

function clone<T>(value: T): T {
  return structuredClone(value);
}

class MemoryCollection<T extends Doc> implements Collection<T> {
  private readonly docs = new Map<string, T>();

  constructor(
    readonly name: string,
    private readonly indexes: ReadonlySet<string>,
  ) {}

  async get(id: string): Promise<T | undefined> {
    const d = this.docs.get(id);
    return d === undefined ? undefined : clone(d);
  }

  async getMany(ids: readonly string[]): Promise<(T | undefined)[]> {
    return ids.map((id) => {
      const d = this.docs.get(id);
      return d === undefined ? undefined : clone(d);
    });
  }

  async put(doc: T): Promise<void> {
    this.docs.set(doc.id, clone(doc));
  }

  async putMany(docs: readonly T[]): Promise<void> {
    for (const d of docs) this.docs.set(d.id, clone(d));
  }

  async delete(id: string): Promise<void> {
    this.docs.delete(id);
  }

  async deleteMany(ids: readonly string[]): Promise<void> {
    for (const id of ids) this.docs.delete(id);
  }

  async all(): Promise<T[]> {
    return [...this.docs.values()].map(clone);
  }

  private assertIndex(field: string): void {
    if (!this.indexes.has(field)) throw new Error(`Collection "${this.name}" has no index "${field}".`);
  }

  async where(field: string, value: IndexValue): Promise<T[]> {
    this.assertIndex(field);
    const out: T[] = [];
    for (const d of this.docs.values()) {
      if ((d as Record<string, unknown>)[field] === value) out.push(clone(d));
    }
    return out;
  }

  async deleteWhere(field: string, value: IndexValue): Promise<number> {
    this.assertIndex(field);
    let n = 0;
    for (const [id, d] of this.docs) {
      if ((d as Record<string, unknown>)[field] === value) {
        this.docs.delete(id);
        n++;
      }
    }
    return n;
  }

  async count(): Promise<number> {
    return this.docs.size;
  }

  async clear(): Promise<void> {
    this.docs.clear();
  }
}

/** In-memory database used by tests, the development harness, and as a fallback. */
export class MemoryDatabase implements DocumentDatabase {
  private readonly collections = new Map<string, MemoryCollection<Doc>>();

  constructor(schema: DatabaseSchema) {
    for (const c of schema.collections) {
      this.collections.set(c.name, new MemoryCollection(c.name, new Set(c.indexes)));
    }
  }

  collection<T extends Doc>(name: string): Collection<T> {
    const c = this.collections.get(name);
    if (!c) throw new Error(`Unknown collection "${name}".`);
    return c as unknown as Collection<T>;
  }

  close(): void {}
}

export class MemoryKeyValueStore implements KeyValueStore {
  private readonly data = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    return this.data.has(key) ? clone(this.data.get(key) as T) : undefined;
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.data.set(key, clone(value));
  }

  async remove(key: string): Promise<void> {
    this.data.delete(key);
  }
}
