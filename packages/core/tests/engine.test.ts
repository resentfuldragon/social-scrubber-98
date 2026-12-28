import { describe, expect, it } from 'vitest';
import { MemoryDatabase, MemoryKeyValueStore } from '@ss98/storage';
import { PlatformError } from '@ss98/shared-types';
import { DB_SCHEMA } from '../src/index.ts';
import { makeHarness, runJob, scanAll, waitFor } from './helpers.ts';

describe('BulkEngine — basic operations', () => {
  it('deletes and verifies every selected comment', async () => {
    const h = await makeHarness({ count: 5 });
    const ids = await scanAll(h);
    expect(ids).toHaveLength(5);
    const { job } = await runJob(h, 'delete', ids);
    const final = (await h.service.queue.getJob(job.id))!;
    expect(final.state).toBe('completed');
    expect(final.totals.completed).toBe(5);
    expect([...h.adapter.comments.values()].every((c) => c.deleted)).toBe(true);
    // Every task ran an independent verification stage.
    expect(h.adapter.callCount('verify')).toBe(5);
    const tasks = await h.service.listTasks(job.id);
    expect(tasks.every((t) => t.stages.every((s) => s.state === 'completed'))).toBe(true);
    const listing = await h.service.listItems('mock');
    expect(listing.items.every((v) => v.status === 'completed')).toBe(true);
  });

  it('scrambles with verified replacement text', async () => {
    const h = await makeHarness({ count: 3 });
    const ids = await scanAll(h);
    const { job } = await runJob(h, 'scramble', ids);
    const tasks = await h.service.listTasks(job.id);
    for (const t of tasks) {
      const c = h.adapter.comments.get(t.nativeId)!;
      expect(c.deleted).toBe(false);
      expect(c.body).toBe(t.replacementText);
      // Random lowercase words, then the signature as its own paragraph.
      expect(t.replacementText).toMatch(/^[a-z]+( [a-z]+)+\n\nScrambled by Social Scrubber 98$/);
    }
  });

  it('signs custom replacement text too', async () => {
    const h = await makeHarness({ count: 2 });
    const ids = await scanAll(h);
    await runJob(h, 'scramble', ids, { replacement: { mode: 'custom', customText: 'Gone fishing.' } });
    for (const id of ids) {
      const c = h.adapter.comments.get((await h.service.items.get(id))!.nativeId)!;
      expect(c.body).toBe('Gone fishing.\n\nScrambled by Social Scrubber 98');
    }
  });

  it('scramble-and-delete overwrites then deletes, verifying both', async () => {
    const h = await makeHarness({ count: 2 });
    const ids = await scanAll(h);
    const { job } = await runJob(h, 'scramble_delete', ids);
    const tasks = await h.service.listTasks(job.id);
    expect(tasks.map((t) => t.stages.map((s) => s.kind))).toEqual([
      ['edit', 'verify_edit', 'delete', 'verify_delete'],
      ['edit', 'verify_edit', 'delete', 'verify_delete'],
    ]);
    expect(tasks.every((t) => t.state === 'completed')).toBe(true);
    const order = h.adapter.calls.filter((c) => c.nativeId === tasks[0]!.nativeId).map((c) => c.op);
    expect(order).toEqual(['edit', 'verify', 'delete', 'verify']);
  });

  it('tracks comments overwritten but not deleted as partial', async () => {
    const h = await makeHarness({
      count: 2,
      settings: { maxRetries: 0 },
      fail: (op, id) => (op === 'delete' && id === 'c0' ? new PlatformError('forbidden', 'Delete refused (fixture).') : null),
    });
    const ids = await scanAll(h);
    const { job } = await runJob(h, 'scramble_delete', ids);
    const final = (await h.service.queue.getJob(job.id))!;
    expect(final.totals.partial).toBe(1);
    expect(final.totals.failed).toBe(1);
    const t = (await h.service.listTasks(job.id)).find((x) => x.nativeId === 'c0')!;
    expect(t.partial).toBe(true);
    expect(t.stages.find((s) => s.kind === 'verify_edit')!.state).toBe('completed');
    const status = (await h.service.listItems('mock')).items.find((v) => v.item.nativeId === 'c0')!.status;
    expect(status).toBe('partial');
  });

  it('refuses unconfirmed jobs and unsupported operations', async () => {
    const h = await makeHarness({ count: 2, editable: false });
    const ids = await scanAll(h);
    await expect(
      h.service.createJob({ platform: 'mock', operation: 'delete', itemIds: ids, expectedAccountId: 'acct-1', replacement: null, confirmation: { acknowledged: false } }),
    ).rejects.toMatchObject({ code: 'confirmation_required' });
    await expect(
      h.service.createJob({ platform: 'mock', operation: 'scramble', itemIds: ids, expectedAccountId: 'acct-1', replacement: { mode: 'words' }, confirmation: { acknowledged: true } }),
    ).rejects.toMatchObject({ code: 'unsupported' });
    expect(h.adapter.callCount('delete') + h.adapter.callCount('edit')).toBe(0);
  });
});

describe('BulkEngine — safety', () => {
  it('pauses immediately when the account changes and requires the original account to resume', async () => {
    const h = await makeHarness({ count: 6 });
    const ids = await scanAll(h);
    let deletes = 0;
    h.adapter.deleteItem = new Proxy(h.adapter.deleteItem, {
      apply: async (target, thisArg, args) => {
        const r = await Reflect.apply(target, thisArg, args);
        if (++deletes === 2) h.adapter.account = { platform: 'mock', id: 'acct-2', displayName: 'u/someone_else' };
        return r;
      },
    });
    const { job } = await runJob(h, 'delete', ids);
    let j = (await h.service.queue.getJob(job.id))!;
    expect(j.state).toBe('requires_attention');
    expect(j.pause?.reason).toBe('account_changed');
    expect(h.adapter.callCount('delete')).toBe(2);

    await expect(h.service.resumeJob(job.id, true)).rejects.toMatchObject({ code: 'account_mismatch' });
    expect(h.adapter.callCount('delete')).toBe(2);

    h.adapter.account = { platform: 'mock', id: 'acct-1', displayName: 'u/fixture_user' };
    await h.service.resumeJob(job.id, true);
    await h.service.engine.idle();
    j = (await h.service.queue.getJob(job.id))!;
    expect(j.state).toBe('completed');
    expect(j.totals.completed).toBe(6);
  });

  it('pauses when the session expires', async () => {
    const h = await makeHarness({ count: 3 });
    const ids = await scanAll(h);
    h.adapter.account = null;
    await expect(runJob(h, 'delete', ids, { expectedAccountId: 'acct-1' })).rejects.toMatchObject({ code: 'auth_required' });
    expect(h.adapter.callCount('delete')).toBe(0);
  });

  it('rejects job creation when the live account differs from the confirmed one', async () => {
    const h = await makeHarness({ count: 3 });
    const ids = await scanAll(h);
    await expect(runJob(h, 'delete', ids, { expectedAccountId: 'someone-else' })).rejects.toMatchObject({ code: 'account_mismatch' });
    expect(h.adapter.callCount('delete')).toBe(0);
  });

  it('stops safely on unexpected platform behaviour', async () => {
    const h = await makeHarness({ count: 4, fail: (op, id) => (op === 'delete' && id === 'c1' ? new PlatformError('unexpected_platform', 'Delete button not found.') : null) });
    const ids = await scanAll(h);
    const { job } = await runJob(h, 'delete', ids);
    const j = (await h.service.queue.getJob(job.id))!;
    expect(j.state).toBe('requires_attention');
    expect(j.pause?.reason).toBe('unexpected_platform');
    // Nothing after the failing comment was touched.
    const deleted = [...h.adapter.comments.values()].filter((c) => c.deleted).length;
    expect(deleted).toBeLessThan(4);
  });

  it('pauses after too many consecutive failures', async () => {
    const h = await makeHarness({ count: 10, settings: { maxConsecutiveFailures: 3 }, fail: (op) => (op === 'delete' ? new PlatformError('forbidden', 'Nope.') : null) });
    const ids = await scanAll(h);
    const { job } = await runJob(h, 'delete', ids);
    const j = (await h.service.queue.getJob(job.id))!;
    expect(j.pause?.reason).toBe('too_many_failures');
    expect(j.totals.failed).toBe(3);
  });

  it('prevents duplicate tasks for items already queued in another job', async () => {
    const h = await makeHarness({ count: 4 });
    const ids = await scanAll(h);
    const first = await h.service.createJob({ platform: 'mock', operation: 'delete', itemIds: ids.slice(0, 3), expectedAccountId: 'acct-1', replacement: null, confirmation: { acknowledged: true } });
    await h.service.pauseJob(first.job.id);
    const second = await h.service.createJob({ platform: 'mock', operation: 'delete', itemIds: ids, expectedAccountId: 'acct-1', replacement: null, confirmation: { acknowledged: true } });
    expect(second.skippedDuplicates).toBeGreaterThanOrEqual(1);
    await h.service.engine.idle();
    await h.service.resumeJob(first.job.id, true);
    await h.service.engine.idle();
    for (const id of ['c0', 'c1', 'c2', 'c3']) expect(h.adapter.callCount('delete', id)).toBeLessThanOrEqual(1);
  });

  it('skips excluded comments and excluded subreddits', async () => {
    const h = await makeHarness({ count: 8 });
    const ids = await scanAll(h);
    await h.service.addExclusions('mock', 'subreddit', ['r/vintagecomputing']);
    await h.service.addExclusions('mock', 'item', [ids[0]!]);
    const res = await runJob(h, 'delete', ids);
    expect(res.skippedExcluded).toBeGreaterThanOrEqual(2);
    for (const c of h.adapter.comments.values()) {
      if (c.context === 'vintagecomputing') expect(c.deleted).toBe(false);
    }
    const ex = (await h.service.listItems('mock')).items.filter((v) => v.status === 'excluded');
    expect(ex.length).toBe(res.skippedExcluded);
  });
});

describe('BulkEngine — rate limits, retries and verification', () => {
  it('waits out rate limits and continues', async () => {
    const h = await makeHarness({ count: 3, fail: (op, id, n) => (op === 'delete' && id === 'c1' && n === 1 ? new PlatformError('rate_limited', '429', { retryAfterMs: 30_000 }) : null) });
    const ids = await scanAll(h);
    const { job } = await runJob(h, 'delete', ids);
    expect((await h.service.queue.getJob(job.id))!.state).toBe('completed');
    expect(h.sleeps).toContain(30_000);
    const logs = await h.service.queryLogs({ levels: ['WARNING'] });
    expect(logs.some((l) => /rate limit/i.test(l.message))).toBe(true);
  });

  it('pauses on rate limit when auto-wait is disabled', async () => {
    const h = await makeHarness({ count: 3, settings: { autoWaitOnRateLimit: false }, fail: (op) => (op === 'delete' ? new PlatformError('rate_limited', '429', { retryAfterMs: 1000 }) : null) });
    const ids = await scanAll(h);
    const { job } = await runJob(h, 'delete', ids);
    const j = (await h.service.queue.getJob(job.id))!;
    expect(j.state).toBe('paused');
    expect(j.pause?.reason).toBe('rate_limited');
  });

  it('retries transient network errors with backoff, then pauses', async () => {
    const h = await makeHarness({ count: 2, settings: { maxRetries: 2, retryBackoffMs: 1000 }, fail: (op) => (op === 'delete' ? new PlatformError('network', 'Offline.') : null) });
    const ids = await scanAll(h);
    const { job } = await runJob(h, 'delete', ids);
    const j = (await h.service.queue.getJob(job.id))!;
    expect(j.state).toBe('requires_attention');
    expect(j.pause?.reason).toBe('network');
    expect(h.sleeps).toEqual(expect.arrayContaining([1000, 2000]));
  });

  it('recovers when the network comes back', async () => {
    const h = await makeHarness({ count: 2, fail: (op, _id, n) => (op === 'delete' && n === 1 ? new PlatformError('network', 'Offline.') : null) });
    const ids = await scanAll(h);
    const { job } = await runJob(h, 'delete', ids);
    expect((await h.service.queue.getJob(job.id))!.totals.completed).toBe(2);
  });

  it('treats "not found" on delete as needing verification, not success', async () => {
    const h = await makeHarness({ count: 2 });
    const ids = await scanAll(h);
    h.adapter.comments.get('c0')!.deleted = true; // deleted elsewhere after the scan
    h.adapter.deleteItem = (async (ref) => {
      const c = h.adapter.comments.get(ref.nativeId)!;
      if (c.deleted) throw new PlatformError('not_found', 'Comment could not be located.');
      c.deleted = true;
      return { acknowledged: true, detail: null };
    }) as typeof h.adapter.deleteItem;
    const { job } = await runJob(h, 'delete', ids);
    const tasks = await h.service.listTasks(job.id);
    expect(tasks.every((t) => t.state === 'completed')).toBe(true);
    expect(tasks.find((t) => t.nativeId === 'c0')!.stages[0]!.detail).toMatch(/could not be located/);
  });

  it('fails a task whose deletion cannot be verified', async () => {
    const h = await makeHarness({ count: 1, dropDeletes: () => true });
    const ids = await scanAll(h);
    const { job } = await runJob(h, 'delete', ids);
    const t = (await h.service.listTasks(job.id))[0]!;
    expect(t.state).toBe('failed');
    expect(t.lastError?.code).toBe('verification_failed');
    expect(h.adapter.callCount('verify')).toBe(3);
  });

  it('batched verification re-queues deletions that did not persist and cools down when throttled', async () => {
    const h = await makeHarness({
      count: 4,
      verification: { mode: 'batched', batchSize: 2 },
      // First delete of each comment is silently dropped.
      dropDeletes: (_id, n) => n === 1,
    });
    const ids = await scanAll(h);
    const { job } = await runJob(h, 'delete', ids);
    const j = (await h.service.queue.getJob(job.id))!;
    expect(j.state).toBe('completed');
    expect(j.totals.completed).toBe(4);
    expect(h.adapter.callCount('delete')).toBe(8);
    expect(h.sleeps).toContain(5 * 60_000);
    const warn = await h.service.queryLogs({ levels: ['WARNING'] });
    expect(warn.some((l) => /did not persist/.test(l.message))).toBe(true);
  });

  it('deletes without overwrite when the platform refuses edits and the option is set', async () => {
    const h = await makeHarness({ count: 1, fail: (op) => (op === 'edit' ? new PlatformError('edit_refused', 'Archived.') : null) });
    const ids = await scanAll(h);
    const { job } = await runJob(h, 'scramble_delete', ids, { options: { deleteIfEditRefused: true } });
    const t = (await h.service.listTasks(job.id))[0]!;
    expect(t.state).toBe('completed');
    expect(t.stages.map((s) => s.state)).toEqual(['skipped', 'skipped', 'completed', 'completed']);
  });
});

describe('BulkEngine — pause, resume, cancel, retry, restart', () => {
  it('pauses and resumes a running job', async () => {
    const h = await makeHarness({ count: 20, latencyMs: 2 });
    const ids = await scanAll(h);
    const { job } = await h.service.createJob({ platform: 'mock', operation: 'delete', itemIds: ids, expectedAccountId: 'acct-1', replacement: null, confirmation: { acknowledged: true } });
    await waitFor(() => h.adapter.callCount('delete') >= 2);
    const paused = await h.service.pauseJob(job.id);
    expect(paused.state).toBe('paused');
    const after = h.adapter.callCount('delete');
    await new Promise((r) => setTimeout(r, 30));
    expect(h.adapter.callCount('delete')).toBe(after);
    expect((await h.service.queryLogs({ levels: ['PAUSED'] })).some((l) => l.message === 'User paused operation.')).toBe(true);
    await h.service.resumeJob(job.id, false);
    await h.service.engine.idle();
    expect((await h.service.queue.getJob(job.id))!.totals.completed).toBe(20);
  });

  it('cancels a running job and marks remaining tasks canceled', async () => {
    const h = await makeHarness({ count: 20, latencyMs: 2 });
    const ids = await scanAll(h);
    const { job } = await h.service.createJob({ platform: 'mock', operation: 'delete', itemIds: ids, expectedAccountId: 'acct-1', replacement: null, confirmation: { acknowledged: true } });
    await waitFor(() => h.adapter.callCount('delete') >= 3);
    const c = await h.service.cancelJob(job.id);
    expect(c.state).toBe('canceled');
    expect(c.totals.canceled).toBeGreaterThan(0);
    expect(c.totals.completed + c.totals.canceled).toBe(20);
  });

  it('on Stop, verifies an edit that was already sent instead of calling it canceled', async () => {
    let jobId = '';
    let stopped = false;
    const h = await makeHarness({
      count: 5,
      latencyMs: 5,
      // Press Stop while the first edit is on its way to the platform.
      fail: (op) => {
        if (op === 'edit' && !stopped) {
          stopped = true;
          void h.service.cancelJob(jobId);
        }
        return null;
      },
    });
    const ids = await scanAll(h);
    const { job } = await h.service.createJob({ platform: 'mock', operation: 'scramble', itemIds: ids, expectedAccountId: 'acct-1', replacement: { mode: 'words' }, confirmation: { acknowledged: true } });
    jobId = job.id;
    await h.service.engine.idle();
    const final = (await h.service.queue.getJob(job.id))!;
    expect(final.state).toBe('canceled');
    // The edit that reached the platform is recorded as done (and was verified), the rest as canceled.
    expect(h.adapter.callCount('edit')).toBe(1);
    expect(final.totals.completed).toBe(1);
    expect(final.totals.canceled).toBe(4);
    const done = (await h.service.listTasks(job.id)).find((t) => t.state === 'completed')!;
    expect(done.stages.map((s) => s.state)).toEqual(['completed', 'completed']);
    expect(h.adapter.comments.get(done.nativeId)!.body).toBe(done.replacementText);
  });

  it('manual retry re-processes only failed comments, after confirmation', async () => {
    let broken = true;
    const h = await makeHarness({ count: 3, settings: { maxRetries: 0 }, fail: (op, id) => (broken && op === 'delete' && id === 'c2' ? new PlatformError('forbidden', 'Nope.') : null) });
    const ids = await scanAll(h);
    const { job } = await runJob(h, 'delete', ids);
    expect((await h.service.queue.getJob(job.id))!.totals.failed).toBe(1);
    await expect(h.service.retryFailed(job.id, false)).rejects.toMatchObject({ code: 'confirmation_required' });
    broken = false;
    await h.service.retryFailed(job.id, true);
    await h.service.engine.idle();
    const j = (await h.service.queue.getJob(job.id))!;
    expect(j.totals.completed).toBe(3);
    expect(h.adapter.callCount('delete', 'c0')).toBe(1);
  });

  it('restores an interrupted job after restart and requires explicit confirmation', async () => {
    const db = new MemoryDatabase(DB_SCHEMA);
    const kv = new MemoryKeyValueStore();
    const h1 = await makeHarness({ count: 10, db, kv, latencyMs: 2 });
    const ids = await scanAll(h1);
    const { job } = await h1.service.createJob({ platform: 'mock', operation: 'delete', itemIds: ids, expectedAccountId: 'acct-1', replacement: null, confirmation: { acknowledged: true } });
    await waitFor(() => h1.adapter.callCount('delete') >= 3);
    // Simulate a browser crash: persist a "running" snapshot and drop the engine.
    const snapshot = structuredClone((await h1.service.queue.getJob(job.id))!);
    await h1.service.pauseJob(job.id);
    snapshot.state = 'running';
    await h1.service.queue.putJob(snapshot);
    const tasks = await h1.service.listTasks(job.id);
    const mid = tasks.find((t) => t.state === 'pending')!;
    mid.state = 'in_progress';
    mid.stages[0]!.state = 'in_progress';
    mid.stages[0]!.startedAt = new Date().toISOString();
    mid.stages[0]!.attempts = 1;
    h1.adapter.comments.get(mid.nativeId)!.deleted = true; // the delete reached the platform before the crash
    await h1.service.queue.putTask(mid);

    const h2 = await makeHarness({ count: 0, db, kv });
    for (const [k, v] of h1.adapter.comments) h2.adapter.comments.set(k, v);
    const restored = (await h2.service.queue.getJob(job.id))!;
    expect(restored.state).toBe('paused');
    expect(restored.pause?.reason).toBe('restart');
    expect(restored.requiresConfirmation).toBe(true);
    await h2.service.engine.idle();
    expect(h2.adapter.callCount('delete')).toBe(0);
    await expect(h2.service.resumeJob(job.id, false)).rejects.toMatchObject({ code: 'confirmation_required' });
    await h2.service.resumeJob(job.id, true);
    await h2.service.engine.idle();
    const done = (await h2.service.queue.getJob(job.id))!;
    expect(done.state).toBe('completed');
    expect(done.totals.completed).toBe(10);
    // The interrupted delete was verified first rather than blindly repeated.
    expect(h2.adapter.callCount('delete', mid.nativeId)).toBe(0);
    const t = (await h2.service.listTasks(job.id)).find((x) => x.id === mid.id)!;
    expect(t.stages[0]!.detail).toMatch(/Already applied/);
  });

  it('cancels interrupted jobs on restart when queue persistence is disabled', async () => {
    const db = new MemoryDatabase(DB_SCHEMA);
    const kv = new MemoryKeyValueStore();
    const h1 = await makeHarness({ count: 3, db, kv, settings: { persistQueue: false } });
    const ids = await scanAll(h1);
    const { job } = await h1.service.createJob({ platform: 'mock', operation: 'delete', itemIds: ids, expectedAccountId: 'acct-1', replacement: null, confirmation: { acknowledged: true } });
    await h1.service.engine.idle();
    const j = (await h1.service.queue.getJob(job.id))!;
    j.state = 'running';
    await h1.service.queue.putJob(j);
    const h2 = await makeHarness({ count: 0, db, kv });
    expect((await h2.service.queue.getJob(job.id))!.state).toBe('canceled');
  });

  it('reports honest progress and ETA only after enough samples', async () => {
    const h = await makeHarness({ count: 6, latencyMs: 1 });
    const ids = await scanAll(h);
    const seen: (number | null)[] = [];
    h.service.on((e) => {
      if (e.type === 'progress' && e.progress) seen.push(e.progress.etaMs);
    });
    await runJob(h, 'delete', ids);
    expect(seen[0]).toBeNull();
    expect(seen.some((x) => typeof x === 'number')).toBe(true);
  });
});
