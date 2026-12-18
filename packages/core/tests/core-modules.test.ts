import { describe, expect, it } from 'vitest';
import { type ContentItem, emptyFilter, defaultSettings } from '@ss98/shared-types';
import { MemoryDatabase } from '@ss98/storage';
import {
  ActivityLog,
  DB_SCHEMA,
  PlatformRegistry,
  applyFilter,
  csvCell,
  exportCsv,
  exportHtml,
  exportJson,
  generateRandomWords,
  SAFE_WORDS,
  withScrambleSignature,
  jsonForScript,
  maskAccount,
  normalizeSettings,
  redact,
  safeUrl,
  sanitizeText,
  seededRng,
  selection,
  toBackupItem,
  type ItemView,
} from '../src/index.ts';
import { mockDescriptor } from '../src/testing/index.ts';

function item(id: string, over: Partial<ContentItem> = {}): ContentItem {
  return {
    id,
    platform: 'reddit',
    accountId: 'a',
    accountKey: 'reddit:a',
    nativeId: id,
    contentType: 'comment',
    text: 'hello world',
    textLength: 11,
    createdAt: '2024-05-10T12:00:00.000Z',
    createdAtLabel: null,
    permalink: null,
    meta: { subreddit: 'pics', score: 10, isReply: false },
    discoveredAt: '',
    lastSeenAt: '',
    lifecycle: 'present',
    lifecycleUpdatedAt: null,
    ...over,
  };
}

const v = (i: ContentItem, status: ItemView['status'] = 'not_processed'): ItemView => ({ item: i, status });

describe('filters', () => {
  const views = [
    v(item('1', { text: 'I love retro computers', meta: { subreddit: 'retro', score: 50 } })),
    v(item('2', { text: 'Floppy disks forever', meta: { subreddit: 'Pics', score: -3 }, createdAt: '2020-01-01T00:00:00Z' })),
    v(item('3', { text: null, textLength: null, meta: { subreddit: 'retro', score: null }, createdAt: null })),
    v(item('4', { text: 'reply here', contentType: 'reply', meta: { subreddit: 'news', score: 2, isReply: true } }), 'completed'),
  ];

  it('combines keyword, subreddit, score and date filters with AND', () => {
    const f = { ...emptyFilter(), keywordsInclude: 'retro, floppy', subreddits: 'r/retro, pics', scoreMin: 0 };
    expect(applyFilter(views, f).map((x) => x.item.id)).toEqual(['1']);
    const d = { ...emptyFilter(), dateTo: '2021-12-31' };
    expect(applyFilter(views, d).map((x) => x.item.id)).toEqual(['2']);
    const ex = { ...emptyFilter(), keywordsExclude: 'floppy', excludedSubreddits: 'news' };
    // Item 3 has no stored text, so an active keyword filter cannot vouch for it: excluded by default.
    expect(applyFilter(views, ex).map((x) => x.item.id)).toEqual(['1']);
    expect(applyFilter(views, { ...ex, unknownMetadata: 'include' }).map((x) => x.item.id)).toEqual(['1', '3']);
  });

  it('excludes items with unknown metadata unless asked to include them', () => {
    const f = { ...emptyFilter(), dateFrom: '2019-01-01' };
    expect(applyFilter(views, f).map((x) => x.item.id)).not.toContain('3');
    expect(applyFilter(views, { ...f, unknownMetadata: 'include' }).map((x) => x.item.id)).toContain('3');
  });

  it('filters by status, kind, and all-keyword mode', () => {
    expect(applyFilter(views, { ...emptyFilter(), statuses: ['completed'] }).map((x) => x.item.id)).toEqual(['4']);
    expect(applyFilter(views, { ...emptyFilter(), kind: 'reply' }).map((x) => x.item.id)).toEqual(['4']);
    expect(applyFilter(views, { ...emptyFilter(), keywordsInclude: 'retro, love', includeMode: 'all' }).map((x) => x.item.id)).toEqual(['1']);
  });

  it('selection helpers never select excluded items', () => {
    const vs = [v(item('a')), v(item('b'), 'excluded')];
    expect([...selection.selectMatching(new Set(), vs)]).toEqual(['a']);
    expect([...selection.invert(new Set(['a']), vs)]).toEqual([]);
    expect([...selection.deselectMatching(new Set(['a', 'b']), vs)]).toEqual([]);
    expect([...selection.prune(new Set(['a', 'b', 'zzz']), vs)]).toEqual(['a']);
  });
});

describe('random words', () => {
  it('generates lowercase words from the safe list, about the requested length', () => {
    const t = generateRandomWords({ length: 120, rng: seededRng(1) });
    expect(t.length).toBeGreaterThanOrEqual(120);
    expect(t.length).toBeLessThan(135);
    expect(t).toMatch(/^[a-z]+( [a-z]+)+$/);
    const words = t.split(' ');
    expect(words.every((w) => SAFE_WORDS.includes(w))).toBe(true);
    expect(words.some((w, i) => i > 0 && w === words[i - 1])).toBe(false);
    expect(generateRandomWords({ length: 120, rng: seededRng(1) })).toBe(t);
    expect(generateRandomWords({ length: 120, rng: seededRng(2) })).not.toBe(t);
  });

  it('uses a large list of unique, plain lowercase words', () => {
    expect(SAFE_WORDS.length).toBeGreaterThanOrEqual(500);
    expect(new Set(SAFE_WORDS).size).toBe(SAFE_WORDS.length);
    for (const w of SAFE_WORDS) expect(w).toMatch(/^[a-z]{3,10}$/);
    for (const w of ['maple', 'chair', 'read', 'forest', 'ocean', 'axiom', 'rug', 'fish', 'total']) expect(SAFE_WORDS).toContain(w);
  });

  it('signs scrambled text once, as its own paragraph', () => {
    expect(withScrambleSignature('maple chair read')).toBe('maple chair read\n\nScrambled by Social Scrubber 98');
    expect(withScrambleSignature('[removed]  \n')).toBe('[removed]\n\nScrambled by Social Scrubber 98');
    expect(withScrambleSignature('Bye.\n\nScrambled by Social Scrubber 98')).toBe('Bye.\n\nScrambled by Social Scrubber 98');
    expect(withScrambleSignature('   ')).toBe('Scrambled by Social Scrubber 98');
  });
});

describe('privacy helpers', () => {
  it('redacts tokens, secrets and emails from log messages', () => {
    const r = redact('modhash=abc123def456 user jane.doe@example.com token: eyJhbGciOiJIUzI1NiJ9abcdefghijklmnop sid="xyz"');
    expect(r).not.toContain('abc123def456');
    expect(r).not.toContain('jane.doe');
    expect(r).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(r).not.toContain('xyz');
    expect(r).toContain('ja***@example.com');
  });

  it('masks account labels', () => {
    expect(maskAccount('u/example')).toBe('u/ex***');
    expect(maskAccount('jane@x.com')).toBe('ja***@x.com');
  });

  it('only allows http(s) links to known hosts', () => {
    expect(safeUrl('javascript:alert(1)', ['reddit.com'])).toBeNull();
    expect(safeUrl('https://evil.com/x', ['reddit.com'])).toBeNull();
    expect(safeUrl('https://old.reddit.com/r/x', ['reddit.com'])).toBe('https://old.reddit.com/r/x');
    expect(safeUrl('https://notreddit.com', ['reddit.com'])).toBeNull();
  });

  it('strips control and bidi-override characters', () => {
    expect(sanitizeText('a\u0000b\u202Ec\r\nd')).toBe('abc\nd');
  });
});

describe('activity log', () => {
  it('persists, filters, searches and prunes entries', async () => {
    const db = new MemoryDatabase(DB_SCHEMA);
    let now = Date.UTC(2024, 0, 1);
    const log = new ActivityLog(db.collection('logs'), { now: () => now });
    await log.info('Reddit comment scan started.', { platform: 'reddit', operation: 'scan' });
    now += 1000;
    await log.success('YouTube comment successfully deleted.', { platform: 'youtube', operation: 'delete' });
    now += 40 * 86_400_000;
    await log.warn('Platform rate limit detected.', { platform: 'reddit', operation: 'delete' });
    expect((await log.query({ platform: 'reddit' })).length).toBe(2);
    expect((await log.query({ levels: ['SUCCESS'] }))[0]!.message).toMatch(/YouTube/);
    expect((await log.query({ search: 'rate limit' })).length).toBe(1);
    expect((await log.query({ operation: 'scan' })).length).toBe(1);
    expect(await log.prune(30)).toBe(2);
    expect((await log.query()).length).toBe(1);
  });
});

describe('backup exports', () => {
  const evil = item('t1_x', {
    text: '</script><img src=x onerror=alert(1)> =HYPERLINK("http://evil")',
    permalink: 'https://www.reddit.com/r/pics/comments/1/_/x/',
    meta: { subreddit: 'pics', score: 3 },
  });
  const snap = {
    id: 'b1',
    createdAt: '2024-01-01T00:00:00.000Z',
    label: 'Test',
    reason: 'manual' as const,
    platform: 'reddit',
    accountId: 'a',
    accountName: 'u/tester',
    jobId: null,
    itemCount: 1,
    itemIds: ['t1_x'],
    items: [toBackupItem(evil, 'u/tester'), toBackupItem(item('js', { permalink: 'javascript:alert(1)' }), 'u/tester')],
    appVersion: '0.1.0',
  };

  it('JSON round-trips all metadata and carries the disclaimer', () => {
    const doc = JSON.parse(exportJson(snap).content);
    expect(doc.items[0].text).toBe(evil.text);
    expect(doc.items[0].subreddit).toBe('pics');
    expect(doc.items[1].permalink).toBeNull();
    expect(doc.notice).toMatch(/cannot restore/);
    expect(JSON.stringify(doc)).not.toMatch(/modhash|cookie|token/i);
  });

  it('CSV escapes quotes and neutralises formulas', () => {
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    const csv = exportCsv(snap).content;
    expect(csv.startsWith('\uFEFFplatform,')).toBe(true);
    expect(csv).toContain(`"</script><img src=x onerror=alert(1)> =HYPERLINK(""http://evil"")"`);
  });

  it('HTML archive never interpolates comment content into markup', () => {
    const html = exportHtml(snap).content;
    expect(html).not.toContain('</script><img');
    expect(html).toContain('\\u003c/script\\u003e');
    expect(html).toContain("default-src 'none'");
    expect(jsonForScript('<\u2028>')).toBe('"\\u003c\\u2028\\u003e"');
  });
});

describe('settings normalisation', () => {
  it('clamps out-of-range values and rejects unknown enums', () => {
    const s = normalizeSettings({ processing: { pacingMs: 5, maxRetries: 99 }, appearance: { scale: 300, theme: 'neon' }, general: { defaultPlatform: 'myspace' } }, ['youtube', 'reddit']);
    expect(s.processing.pacingMs).toBe(500);
    expect(s.processing.maxRetries).toBe(5);
    expect(s.appearance.scale).toBe(100);
    expect(s.appearance.theme).toBe('classic');
    expect(s.general.defaultPlatform).toBe('youtube');
    expect(normalizeSettings(defaultSettings(), ['youtube'])).toEqual(defaultSettings());
  });
});

describe('platform registry', () => {
  it('rejects descriptors that list operations their capabilities do not support', () => {
    const d = mockDescriptor('x', { capabilities: { checkAuth: 'supported', identifyAccount: 'supported', scan: 'supported', delete: 'supported', edit: 'disabled', verify: 'supported' }, operations: ['delete', 'scramble'] });
    expect(() => new PlatformRegistry().register(d)).toThrow(/scramble/);
  });
});

describe('content-type targeting', () => {
  const post = v(item('p1', { contentType: 'post', text: '', meta: { subreddit: 'pics', title: 'My vintage PC build', linkUrl: 'https://example.com/x' } }));
  const comment = v(item('c1', { text: 'nice build' }));
  const reply = v(item('r1', { contentType: 'reply', text: 'thanks', meta: { isReply: true } }));
  it('limits results to the targeted content types', () => {
    expect(applyFilter([post, comment, reply], { ...emptyFilter(), contentTypes: ['post'] }).map((x) => x.item.id)).toEqual(['p1']);
    expect(applyFilter([post, comment, reply], { ...emptyFilter(), contentTypes: ['comment', 'reply'] }).map((x) => x.item.id)).toEqual(['c1', 'r1']);
    expect(applyFilter([post, comment, reply], emptyFilter())).toHaveLength(3);
  });
  it('searches post titles and never treats posts as comments or replies', () => {
    expect(applyFilter([post, comment], { ...emptyFilter(), keywordsInclude: 'vintage' }).map((x) => x.item.id)).toEqual(['p1']);
    expect(applyFilter([post, comment, reply], { ...emptyFilter(), kind: 'comment', unknownMetadata: 'include' }).map((x) => x.item.id)).toEqual(['c1']);
  });
  it('archives post titles and external links (http/https only)', () => {
    const b = toBackupItem(post.item, 'u/x');
    expect(b).toMatchObject({ contentType: 'post', title: 'My vintage PC build', linkUrl: 'https://example.com/x' });
    expect(toBackupItem(item('p2', { contentType: 'post', meta: { linkUrl: 'javascript:alert(1)' } }), 'u/x').linkUrl).toBeNull();
  });
});
