import { describe, expect, it } from 'vitest';
import { MemoryKeyValueStore } from '@ss98/storage';
import { defaultSettings } from '@ss98/shared-types';
import { makeHarness, runJob, scanAll, waitFor } from './helpers.ts';

describe('ScrubberService', () => {
  it('handles an empty comment history', async () => {
    const h = await makeHarness({ count: 0 });
    const ids = await scanAll(h);
    expect(ids).toEqual([]);
    const o = await h.service.overview();
    expect(o.platforms[0]!.scan.state).toBe('completed');
    expect(o.platforms[0]!.counts.discovered).toBe(0);
  });

  it('scans large histories across many pages without duplicates', async () => {
    const h = await makeHarness({ count: 2500, pageSize: 100 });
    const ids = await scanAll(h);
    expect(ids.length).toBe(2500);
    expect(new Set(ids).size).toBe(2500);
    expect(h.adapter.callCount('scan')).toBe(25);
    const o = await h.service.overview();
    expect(o.platforms[0]!.scan.pages).toBe(25);
  });

  it('refresh stops once a page contains nothing new', async () => {
    const h = await makeHarness({ count: 300, pageSize: 50 });
    await scanAll(h);
    const before = h.adapter.callCount('scan');
    await h.service.startScan('mock', 'refresh');
    await waitFor(async () => (await h.service.overview()).platforms[0]!.scan.state !== 'running');
    expect(h.adapter.callCount('scan') - before).toBe(1);
  });

  it('aborts a scan if the account changes mid-scan and never mixes accounts', async () => {
    const h = await makeHarness({ count: 100, pageSize: 10 });
    let pages = 0;
    const orig = h.adapter.scan.bind(h.adapter);
    h.adapter.scan = async (c, s) => {
      if (++pages === 3) h.adapter.account = { platform: 'mock', id: 'acct-2', displayName: 'u/other' };
      return orig(c, s);
    };
    await h.service.startScan('mock', 'full');
    await waitFor(async () => (await h.service.overview()).platforms[0]!.scan.state !== 'running');
    const o = await h.service.overview();
    expect(o.platforms[0]!.scan.state).toBe('failed');
    expect(o.platforms[0]!.scan.error).toMatch(/account changed/);
    const all = await h.service.items.listForAccount('mock', 'acct-2');
    expect(all.length).toBe(0);
  });

  it('can cancel a running scan', async () => {
    const h = await makeHarness({ count: 500, pageSize: 5, latencyMs: 2 });
    await h.service.startScan('mock', 'full');
    await waitFor(() => h.adapter.callCount('scan') >= 2);
    await h.service.cancelScan('mock');
    await waitFor(async () => (await h.service.overview()).platforms[0]!.scan.state !== 'running');
    expect((await h.service.overview()).platforms[0]!.scan.state).toBe('canceled');
  });

  it('refuses to scan while a job runs on the same platform', async () => {
    const h = await makeHarness({ count: 30, latencyMs: 2 });
    const ids = await scanAll(h);
    await h.service.createJob({ platform: 'mock', operation: 'delete', itemIds: ids, expectedAccountId: 'acct-1', replacement: null, confirmation: { acknowledged: true } });
    await waitFor(() => h.adapter.callCount('delete') >= 1);
    await expect(h.service.startScan('mock', 'full')).rejects.toMatchObject({ code: 'invalid_request' });
    await h.service.cancelJob((await h.service.listJobs())[0]!.id);
  });

  it('previews operations with backup coverage and typed confirmation for large jobs', async () => {
    const h = await makeHarness({ count: 120 });
    const ids = await scanAll(h);
    let p = await h.service.previewJob('mock', 'delete', ids);
    expect(p.eligible).toBe(120);
    expect(p.backup.covered).toBe(0);
    expect(p.typedConfirmation).toBe('DELETE');
    expect(p.irreversible).toBe(true);
    await h.service.exportItems('mock', ids.slice(0, 50), 'json');
    p = await h.service.previewJob('mock', 'delete', ids);
    expect(p.backup.covered).toBe(50);
    await expect(
      h.service.createJob({ platform: 'mock', operation: 'delete', itemIds: ids, expectedAccountId: 'acct-1', replacement: null, confirmation: { acknowledged: true, typed: 'nope' } }),
    ).rejects.toMatchObject({ code: 'confirmation_required' });
    expect(h.adapter.callCount('delete')).toBe(0);
  });

  it('takes an automatic internal snapshot before destructive jobs', async () => {
    const h = await makeHarness({ count: 4 });
    const ids = await scanAll(h);
    const res = await runJob(h, 'delete', ids);
    expect(res.backupId).toBeTruthy();
    const backups = await h.service.listBackups();
    expect(backups[0]!.reason).toBe('pre_job');
    const file = await h.service.exportBackup(res.backupId!, 'json');
    const doc = JSON.parse(file.content);
    expect(doc.items).toHaveLength(4);
    expect(doc.items[0].text).toMatch(/\[fixture\]/);
  });

  it('never persists original text when storage is disabled', async () => {
    const kv = new MemoryKeyValueStore();
    const s = defaultSettings();
    s.backups.storeOriginalText = false;
    await kv.set('settings', s);
    const h = await makeHarness({ count: 3, kv });
    await scanAll(h);
    const raw = await h.db.collection<{ id: string; text: string | null }>('items').all();
    expect(raw.every((i) => i.text === null)).toBe(true);
    // Still available in memory for this session.
    expect((await h.service.listItems('mock')).items[0]!.item.text).toMatch(/fixture/);
    const ids = (await h.service.listItems('mock')).items.map((v) => v.item.id);
    const res = await runJob(h, 'delete', ids);
    expect(res.backupId).toBeNull();
    const tasks = await h.service.listTasks(res.job.id);
    expect(tasks.every((t) => t.preview === null)).toBe(true);
  });

  it('strips stored text when the user disables text storage later', async () => {
    const h = await makeHarness({ count: 3 });
    await scanAll(h);
    const s = await h.service.getSettings();
    await h.service.saveSettings({ ...s, backups: { ...s.backups, storeOriginalText: false } });
    const raw = await h.db.collection<{ id: string; text: string | null }>('items').all();
    expect(raw.every((i) => i.text === null)).toBe(true);
  });

  it('clears data by scope and refuses while jobs are active', async () => {
    const h = await makeHarness({ count: 30, latencyMs: 2 });
    const ids = await scanAll(h);
    const { job } = await h.service.createJob({ platform: 'mock', operation: 'delete', itemIds: ids, expectedAccountId: 'acct-1', replacement: null, confirmation: { acknowledged: true } });
    await waitFor(() => h.adapter.callCount('delete') >= 1);
    await expect(h.service.clearData('history')).rejects.toMatchObject({ code: 'invalid_request' });
    await h.service.cancelJob(job.id);
    await h.service.clearData('all');
    expect((await h.service.listItems('mock')).items).toEqual([]);
    expect(await h.service.listJobs()).toEqual([]);
    expect(await h.service.listBackups()).toEqual([]);
    const logs = await h.service.queryLogs({});
    expect(logs.length).toBe(1);
  });

  it('records account checks in the log without exposing the full account name', async () => {
    const h = await makeHarness({ count: 1 });
    await h.service.checkAuth('mock');
    const logs = await h.service.queryLogs({ operation: 'auth' });
    expect(logs[0]!.message).toContain('u/fi***');
    expect(logs[0]!.message).not.toContain('fixture_user');
  });
});
