import type { KeyValueStore, StorageAreaLike } from './types.ts';

/** KeyValueStore over a WebExtension storage area (e.g. `browser.storage.local`). */
export class StorageAreaKeyValueStore implements KeyValueStore {
  constructor(
    private readonly area: StorageAreaLike,
    private readonly prefix = 'ss98:',
  ) {}

  async get<T>(key: string): Promise<T | undefined> {
    const k = this.prefix + key;
    const res = await this.area.get(k);
    return res[k] as T | undefined;
  }

  async set<T>(key: string, value: T): Promise<void> {
    await this.area.set({ [this.prefix + key]: value });
  }

  async remove(key: string): Promise<void> {
    await this.area.remove(this.prefix + key);
  }
}
