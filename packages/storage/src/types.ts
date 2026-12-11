/**
 * Storage abstraction. The core engine only depends on these interfaces, so
 * the Firefox build (IndexedDB + browser.storage.local) and a future desktop
 * build (SQLite / filesystem) can supply their own implementations.
 */

export type IndexValue = string | number;

export interface Doc {
  id: string;
}

export interface Collection<T extends Doc> {
  readonly name: string;
  get(id: string): Promise<T | undefined>;
  getMany(ids: readonly string[]): Promise<(T | undefined)[]>;
  put(doc: T): Promise<void>;
  putMany(docs: readonly T[]): Promise<void>;
  delete(id: string): Promise<void>;
  deleteMany(ids: readonly string[]): Promise<void>;
  all(): Promise<T[]>;
  /** Exact match on an indexed field declared in the schema. */
  where(field: string, value: IndexValue): Promise<T[]>;
  /** Delete all documents with the given indexed value. Returns the number removed. */
  deleteWhere(field: string, value: IndexValue): Promise<number>;
  count(): Promise<number>;
  clear(): Promise<void>;
}

export interface CollectionSchema {
  name: string;
  /** Top-level document fields that can be queried with `where`. */
  indexes: readonly string[];
}

export interface DatabaseSchema {
  name: string;
  version: number;
  collections: readonly CollectionSchema[];
}

export interface DocumentDatabase {
  collection<T extends Doc>(name: string): Collection<T>;
  close(): void;
}

/** Small key-value store for settings and flags (browser.storage.local in the extension). */
export interface KeyValueStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  remove(key: string): Promise<void>;
}

/** Structural subset of `browser.storage.StorageArea` so this package has no Firefox dependency. */
export interface StorageAreaLike {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}
