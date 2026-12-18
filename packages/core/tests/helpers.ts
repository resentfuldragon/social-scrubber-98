import { MemoryDatabase, MemoryKeyValueStore } from '@ss98/storage';
import { UnlockedEntitlements } from '@ss98/entitlements';
import type { AppSettings } from '@ss98/shared-types';
import { DB_SCHEMA, PlatformRegistry, ScrubberService, seededRng } from '../src/index.ts';
import { MockPlatformAdapter, type MockAdapterOptions, makeMockComments } from '../src/testing/index.ts';

export interface Harness {
  service: ScrubberService;
  adapter: MockPlatformAdapter;
  db: MemoryDatabase;
  kv: MemoryKeyValueStore;
  registry: PlatformRegistry;
  sleeps: number[];
}

/** Instant sleep that still honours abort signals. */
export function instantSleep(log: number[]) {
  return (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      log.push(ms);
      if (signal?.aborted) {
        const e = new Error('Aborted');
        e.name = 'AbortError';
        reject(e);
        return;
      }
      setTimeout(resolve, 0);
    });
}

export async function makeHarness(
  opts: MockAdapterOptions & { count?: number; settings?: Partial<AppSettings['processing']>; db?: MemoryDatabase; kv?: MemoryKeyValueStore } = {},
): Promise<Harness> {
  const db = opts.db ?? new MemoryDatabase(DB_SCHEMA);
  const kv = opts.kv ?? new MemoryKeyValueStore();
  const adapter = new MockPlatformAdapter({ comments: makeMockComments(opts.count ?? 10), ...opts });
  const registry = new PlatformRegistry().register(adapter.descriptor, () => adapter);
  const sleeps: number[] = [];
  if (opts.settings) {
    const base = (await kv.get<AppSettings>('settings')) ?? ({} as AppSettings);
    await kv.set('settings', { ...base, processing: { ...(base.processing ?? {}), pacingMs: 500, ...opts.settings } });
  }
  const service = await ScrubberService.create({
    db,
    kv,
    registry,
    entitlements: new UnlockedEntitlements(),
    appVersion: '0.0.0-test',
    sleep: instantSleep(sleeps),
    rng: seededRng(42),
    scanPageDelayMs: 0,
  });
  return { service, adapter, db, kv, registry, sleeps };
}

export async function scanAll(h: Harness): Promise<string[]> {
  await h.service.startScan('mock', 'full');
  await waitFor(async () => (await h.service.overview()).platforms[0]!.scan.state !== 'running');
  const listing = await h.service.listItems('mock');
  return listing.items.map((v) => v.item.id);
}

export async function waitFor(pred: () => Promise<boolean> | boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!(await pred())) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 2));
  }
}

export async function runJob(h: Harness, operation: 'delete' | 'scramble' | 'scramble_delete', ids: string[], extra: Partial<Parameters<ScrubberService['createJob']>[0]> = {}) {
  const res = await h.service.createJob({
    platform: 'mock',
    operation,
    itemIds: ids,
    expectedAccountId: h.adapter.account?.id ?? 'acct-1',
    replacement: operation === 'delete' ? null : { mode: 'words', wordsLength: 'short' },
    confirmation: { acknowledged: true, typed: 'DELETE' },
    ...extra,
  });
  await h.service.engine.idle();
  return res;
}
