import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { IndexedDbDatabase, MemoryDatabase, MemoryKeyValueStore, StorageAreaKeyValueStore, type DatabaseSchema, type DocumentDatabase } from '../src/index.ts';

const schema: DatabaseSchema = { name: 'test-db', version: 1, collections: [{ name: 'things', indexes: ['group'] }] };

interface Thing {
  id: string;
  group: string;
  n: number;
}

async function exercise(db: DocumentDatabase): Promise<void> {
  const c = db.collection<Thing>('things');
  await c.put({ id: 'a', group: 'x', n: 1 });
  await c.putMany([
    { id: 'b', group: 'x', n: 2 },
    { id: 'c', group: 'y', n: 3 },
  ]);
  expect(await c.count()).toBe(3);
  expect((await c.get('b'))?.n).toBe(2);
  expect(await c.get('zzz')).toBeUndefined();
  expect((await c.getMany(['c', 'nope', 'a'])).map((t) => t?.id)).toEqual(['c', undefined, 'a']);
  expect((await c.where('group', 'x')).map((t) => t.id).sort()).toEqual(['a', 'b']);
  // Returned documents are copies, not live references.
  const got = (await c.get('a'))!;
  got.n = 999;
  expect((await c.get('a'))!.n).toBe(1);
  expect(await c.deleteWhere('group', 'x')).toBe(2);
  expect((await c.all()).map((t) => t.id)).toEqual(['c']);
  await c.deleteMany(['c']);
  expect(await c.count()).toBe(0);
  await c.put({ id: 'd', group: 'z', n: 4 });
  await c.clear();
  expect(await c.count()).toBe(0);
  await expect(c.where('missing', 'x')).rejects.toThrow(/no index/);
}

describe('storage implementations', () => {
  it('MemoryDatabase satisfies the collection contract', async () => {
    await exercise(new MemoryDatabase(schema));
  });

  it('IndexedDbDatabase satisfies the collection contract and persists across reopen', async () => {
    const db = await IndexedDbDatabase.open(schema);
    await exercise(db);
    await db.collection<Thing>('things').put({ id: 'keep', group: 'k', n: 7 });
    db.close();
    const again = await IndexedDbDatabase.open(schema);
    expect((await again.collection<Thing>('things').get('keep'))?.n).toBe(7);
    again.close();
  });

  it('key-value stores round-trip values', async () => {
    const mem = new MemoryKeyValueStore();
    await mem.set('k', { a: 1 });
    expect(await mem.get('k')).toEqual({ a: 1 });
    await mem.remove('k');
    expect(await mem.get('k')).toBeUndefined();

    const backing = new Map<string, unknown>();
    const area = {
      get: async (k: string | string[] | null) => Object.fromEntries([...backing].filter(([key]) => key === k)),
      set: async (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) backing.set(k, v);
      },
      remove: async (k: string | string[]) => {
        backing.delete(k as string);
      },
    };
    const kv = new StorageAreaKeyValueStore(area);
    await kv.set('settings', { x: true });
    expect(backing.has('ss98:settings')).toBe(true);
    expect(await kv.get('settings')).toEqual({ x: true });
    await kv.remove('settings');
    expect(await kv.get('settings')).toBeUndefined();
  });
});
