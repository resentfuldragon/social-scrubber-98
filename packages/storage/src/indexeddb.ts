import type { Collection, DatabaseSchema, Doc, DocumentDatabase, IndexValue } from './types.ts';

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}

class IdbCollection<T extends Doc> implements Collection<T> {
  constructor(
    private readonly db: IDBDatabase,
    readonly name: string,
    private readonly indexes: ReadonlySet<string>,
  ) {}

  private store(mode: IDBTransactionMode): { store: IDBObjectStore; done: Promise<void> } {
    const tx = this.db.transaction(this.name, mode);
    return { store: tx.objectStore(this.name), done: txDone(tx) };
  }

  async get(id: string): Promise<T | undefined> {
    const { store } = this.store('readonly');
    return (await req(store.get(id))) as T | undefined;
  }

  async getMany(ids: readonly string[]): Promise<(T | undefined)[]> {
    if (ids.length === 0) return [];
    const { store, done } = this.store('readonly');
    const results = await Promise.all(ids.map((id) => req(store.get(id)) as Promise<T | undefined>));
    await done;
    return results;
  }

  async put(doc: T): Promise<void> {
    const { store, done } = this.store('readwrite');
    store.put(doc);
    await done;
  }

  async putMany(docs: readonly T[]): Promise<void> {
    if (docs.length === 0) return;
    const { store, done } = this.store('readwrite');
    for (const d of docs) store.put(d);
    await done;
  }

  async delete(id: string): Promise<void> {
    const { store, done } = this.store('readwrite');
    store.delete(id);
    await done;
  }

  async deleteMany(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const { store, done } = this.store('readwrite');
    for (const id of ids) store.delete(id);
    await done;
  }

  async all(): Promise<T[]> {
    const { store } = this.store('readonly');
    return (await req(store.getAll())) as T[];
  }

  private assertIndex(field: string): void {
    if (!this.indexes.has(field)) throw new Error(`Collection "${this.name}" has no index "${field}".`);
  }

  async where(field: string, value: IndexValue): Promise<T[]> {
    this.assertIndex(field);
    const { store } = this.store('readonly');
    return (await req(store.index(field).getAll(IDBKeyRange.only(value)))) as T[];
  }

  async deleteWhere(field: string, value: IndexValue): Promise<number> {
    this.assertIndex(field);
    const { store, done } = this.store('readwrite');
    const keys = await req(store.index(field).getAllKeys(IDBKeyRange.only(value)));
    for (const k of keys) store.delete(k);
    await done;
    return keys.length;
  }

  async count(): Promise<number> {
    const { store } = this.store('readonly');
    return req(store.count());
  }

  async clear(): Promise<void> {
    const { store, done } = this.store('readwrite');
    store.clear();
    await done;
  }
}

export class IndexedDbDatabase implements DocumentDatabase {
  private readonly collections = new Map<string, IdbCollection<Doc>>();

  private constructor(
    private readonly db: IDBDatabase,
    schema: DatabaseSchema,
  ) {
    for (const c of schema.collections) {
      this.collections.set(c.name, new IdbCollection(db, c.name, new Set(c.indexes)));
    }
  }

  /** Open (and create/upgrade) a database from a declarative schema. */
  static open(schema: DatabaseSchema, factory: IDBFactory = indexedDB): Promise<IndexedDbDatabase> {
    return new Promise((resolve, reject) => {
      const open = factory.open(schema.name, schema.version);
      open.onupgradeneeded = () => {
        const db = open.result;
        const tx = open.transaction!;
        for (const c of schema.collections) {
          const store = db.objectStoreNames.contains(c.name) ? tx.objectStore(c.name) : db.createObjectStore(c.name, { keyPath: 'id' });
          for (const idx of c.indexes) {
            if (!store.indexNames.contains(idx)) store.createIndex(idx, idx, { unique: false });
          }
        }
      };
      open.onsuccess = () => resolve(new IndexedDbDatabase(open.result, schema));
      open.onerror = () => reject(open.error ?? new Error('Could not open IndexedDB'));
      open.onblocked = () => reject(new Error('IndexedDB upgrade blocked by another open page. Close other Social Scrubber 98 pages and retry.'));
    });
  }

  collection<T extends Doc>(name: string): Collection<T> {
    const c = this.collections.get(name);
    if (!c) throw new Error(`Unknown collection "${name}".`);
    return c as unknown as Collection<T>;
  }

  close(): void {
    this.db.close();
  }
}
