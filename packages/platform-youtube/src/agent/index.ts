/**
 * YouTube page agent — runs as a content script INSIDE the Google My Activity
 * "Your YouTube comments" page (myactivity.google.com/page?page=youtube_comments).
 *
 * It reads the comments rendered on the page and clicks the page's own
 * "Delete activity item" buttons. It never reads cookies, never calls
 * Google's internal APIs, and never interacts with another account.
 *
 * Google's markup uses obfuscated class names that change often, so the
 * parser relies on accessible labels (aria-label), link targets and text
 * patterns instead. When the expected structure is missing it reports
 * `unexpected` rather than guessing.
 */
import { hashString } from '@ss98/shared-types';
import { combineDateTime, parseDateLabel, parseTimeLabel } from '../dates.ts';

export interface AgentLocator {
  fp: string;
  commentId: string | null;
  createdAt: string | null;
}

export interface AgentItem {
  fp: string;
  commentId: string | null;
  text: string | null;
  videoTitle: string | null;
  videoUrl: string | null;
  channel: string | null;
  dateLabel: string | null;
  timeLabel: string | null;
  createdAt: string | null;
  isReply: boolean | null;
}

export interface AgentStatus {
  url: string;
  pageOk: boolean;
  hl: string | null;
  signedIn: 'yes' | 'no' | 'unknown';
  account: { email: string; name: string | null } | null;
  visible: boolean;
  itemCount: number;
  reachedEnd: boolean;
  /** Delete controls exist but no item could be parsed — structure changed. */
  structureWarning: string | null;
}

export interface AgentError {
  error: 'account_mismatch' | 'signed_out' | 'hidden' | 'unexpected' | 'page_error';
  message: string;
}

export interface YouTubeAgentEnv {
  document: Document;
  location: { href: string };
  isVisible: () => boolean;
  scrollToBottom: () => void;
  now?: () => number;
  /** Polling interval for DOM waits (ms). */
  pollMs?: number;
}

const DELETE_SELECTOR = ['button[aria-label^="Delete activity item"]', '[role="button"][aria-label^="Delete activity item"]', 'button[aria-label^="Delete item"]'].join(',');
const HEADING_SELECTOR = 'h1, h2, h3, [role="heading"]';
const END_MARKER = /reached the end/i;
const ERROR_TEXT = /something went wrong|couldn['’]t|could not|try again|unable to delete/i;
const SUCCESS_TEXT = /deleted|removed/i;
const BOILERPLATE = /^(youtube|details|delete|more|•)$/i;
const TIME_LINE = /^\d{1,2}:\d{2}(\s?[ap]\.?m\.?)?\b/i;
const INLINE = new Set(['A', 'SPAN', 'B', 'I', 'EM', 'STRONG', 'BR', 'IMG', 'WBR', 'MARK', 'SMALL', 'U', 'S', 'CODE']);

export function norm(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

function textWithBreaks(el: Element): string {
  let out = '';
  el.childNodes.forEach((n) => {
    if (n.nodeType === 3) out += n.textContent ?? '';
    else if (n.nodeType === 1) {
      const e = n as Element;
      if (e.tagName === 'BR') out += '\n';
      else if (e.getAttribute('aria-hidden') !== 'true') out += textWithBreaks(e);
    }
  });
  return out;
}

/** Text of all descendant text nodes joined with spaces, so adjacent blocks never run together. */
function spacedText(el: Element): string {
  const parts: string[] = [];
  const walk = (n: Node): void => {
    if (n.nodeType === 3) parts.push(n.textContent ?? '');
    else if (n.nodeType === 1 && (n as Element).getAttribute('aria-hidden') !== 'true') n.childNodes.forEach(walk);
  };
  walk(el);
  return norm(parts.join(' '));
}

function isYouTubeLink(href: string): boolean {
  try {
    const u = new URL(href);
    return /(^|\.)youtube\.com$/.test(u.hostname) || u.hostname === 'youtu.be';
  } catch {
    return false;
  }
}

function videoKey(url: string | null): string {
  if (!url) return '';
  try {
    const u = new URL(url);
    return u.searchParams.get('v') ?? u.pathname;
  } catch {
    return url;
  }
}

export function createYouTubeAgent(env: YouTubeAgentEnv) {
  const doc = env.document;
  const now = env.now ?? (() => Date.now());
  const pollMs = env.pollMs ?? 200;
  const reported = new Set<string>();

  const wait = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        return;
      }
      const t = setTimeout(resolve, ms);
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(t);
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        },
        { once: true },
      );
    });

  function deleteButtons(scope: ParentNode = doc): Element[] {
    return [...scope.querySelectorAll(DELETE_SELECTOR)];
  }

  /** Climb from a delete button to the largest ancestor that belongs to this item only. */
  function itemRootFor(btn: Element): Element {
    let el: Element = btn;
    for (;;) {
      const p = el.parentElement;
      if (!p || p === doc.body || p.tagName === 'MAIN') break;
      if (deleteButtons(p).length > 1) break;
      if (p.querySelector(HEADING_SELECTOR)) break;
      el = p;
    }
    return el;
  }

  function roots(): Element[] {
    const seen = new Set<Element>();
    const out: Element[] = [];
    for (const b of deleteButtons()) {
      const r = itemRootFor(b);
      if (!seen.has(r)) {
        seen.add(r);
        out.push(r);
      }
    }
    return out;
  }

  /** Date headers in document order, used to find the group an item belongs to. */
  function headings(): { el: Element; text: string }[] {
    return [...doc.querySelectorAll(HEADING_SELECTOR)].map((el) => ({ el, text: norm(el.textContent) })).filter((h) => parseDateLabel(h.text, new Date(now())) !== null);
  }

  function dateHeadingFor(root: Element, hs: { el: Element; text: string }[]): string | null {
    let found: string | null = null;
    for (const h of hs) {
      // eslint-disable-next-line no-bitwise
      if (h.el.compareDocumentPosition(root) & 4 /* FOLLOWING */) found = h.text;
      else break;
    }
    return found;
  }

  function blocks(root: Element): { texts: string[]; timeLine: string | null } {
    const out: string[] = [];
    let timeLine: string | null = null;
    const visit = (el: Element): void => {
      const tag = el.tagName;
      if (tag === 'BUTTON' || tag === 'SVG' || tag === 'svg' || tag === 'SCRIPT' || tag === 'STYLE' || el.getAttribute('aria-hidden') === 'true' || el.getAttribute('role') === 'button') return;
      const kids = [...el.children];
      const leafBlock = kids.every((k) => INLINE.has(k.tagName.toUpperCase()));
      if (leafBlock && tag !== 'A') {
        const raw = textWithBreaks(el).replace(/[ \t]+/g, ' ').replace(/\n /g, '\n').trim();
        const flat = norm(raw);
        const isTimeLine = TIME_LINE.test(flat) && flat.length < 40;
        if (isTimeLine && timeLine === null) timeLine = flat;
        const isActionLine = /^(commented on|replied to|commented|replied)\b/i.test(flat) && (!!el.querySelector('a') || flat.length < 20);
        if (!flat || BOILERPLATE.test(flat) || isTimeLine || isActionLine || /•\s*details$/i.test(flat)) return;
        out.push(raw);
        return;
      }
      for (const k of kids) visit(k);
    };
    visit(root);
    return { texts: out, timeLine };
  }

  function parse(root: Element, hs: { el: Element; text: string }[]): AgentItem {
    const links = [...root.querySelectorAll('a[href]')].filter((a) => isYouTubeLink((a as HTMLAnchorElement).href));
    const video = links.find((a) => /\/(watch|shorts|post|live)\b|[?&]v=/.test((a as HTMLAnchorElement).href)) ?? links.find((a) => !/\/(channel|@|c\/|user\/)/.test((a as HTMLAnchorElement).href)) ?? null;
    const channelLink = links.find((a) => a !== video && /\/(channel\/|@|c\/|user\/)/.test((a as HTMLAnchorElement).href)) ?? null;
    const videoUrl = video ? (video as HTMLAnchorElement).href : null;
    let commentId: string | null = null;
    if (videoUrl) {
      try {
        commentId = new URL(videoUrl).searchParams.get('lc');
      } catch {
        commentId = null;
      }
    }
    const all = spacedText(root);
    const { texts, timeLine } = blocks(root);
    const timeMatch = timeLine ? /^\d{1,2}:\d{2}(?:\s?[AaPp]\.?[Mm]\.?)?/.exec(timeLine) : null;
    const timeLabel = timeMatch ? timeMatch[0] : null;
    const dateLabel = dateHeadingFor(root, hs);
    const createdAt = combineDateTime(dateLabel ? parseDateLabel(dateLabel, new Date(now())) : null, timeLabel ? parseTimeLabel(timeLabel) : null);
    const text = texts.length ? texts.join('\n') : null;
    const isReply = /\breplied to\b/i.test(all) ? true : commentId?.includes('.') ? true : /\bcommented on\b/i.test(all) ? false : null;
    const fp = hashString(`${videoKey(videoUrl)}|${norm(text)}|${createdAt ?? dateLabel ?? ''}|${timeLabel ?? ''}`);
    return {
      fp,
      commentId,
      text,
      videoTitle: video ? norm(video.textContent) || null : null,
      videoUrl,
      channel: channelLink ? norm(channelLink.textContent) || null : null,
      dateLabel,
      timeLabel,
      createdAt,
      isReply,
    };
  }

  function parseAll(): { root: Element; item: AgentItem }[] {
    const hs = headings();
    const seenFp = new Map<string, number>();
    return roots().map((root) => {
      const item = parse(root, hs);
      // Disambiguate identical comments posted in the same minute.
      const n = seenFp.get(item.fp) ?? 0;
      seenFp.set(item.fp, n + 1);
      if (n > 0) item.fp = `${item.fp}-${n}`;
      return { root, item };
    });
  }

  function matches(item: AgentItem, loc: AgentLocator): boolean {
    if (loc.commentId && item.commentId) return loc.commentId === item.commentId;
    return item.fp === loc.fp;
  }

  function reachedEnd(): boolean {
    return END_MARKER.test(doc.body?.textContent ?? '');
  }

  function account(): AgentStatus['account'] {
    const el = doc.querySelector('[aria-label^="Google Account:"], a[aria-label*="Google Account"]');
    const label = el?.getAttribute('aria-label') ?? '';
    const email = /\(([^()\s]+@[^()\s]+)\)/.exec(label)?.[1] ?? null;
    if (!email) return null;
    const name = norm(label.replace(/^Google Account:\s*/i, '').replace(/\(.*\)/, '')) || null;
    return { email: email.toLowerCase(), name };
  }

  function status(): AgentStatus {
    const url = env.location.href;
    let pageOk = false;
    let hl: string | null = null;
    try {
      const u = new URL(url);
      pageOk = u.hostname === 'myactivity.google.com' && u.searchParams.get('page') === 'youtube_comments';
      hl = u.searchParams.get('hl');
    } catch {
      /* ignore */
    }
    const acct = account();
    const signedOut = !acct && !!doc.querySelector('a[href*="ServiceLogin"], a[href*="accounts.google.com/signin"], a[href*="accounts.google.com/v3/signin"]');
    const btns = deleteButtons().length;
    const items = parseAll();
    const unparsable = btns > 0 && items.every((i) => !i.item.videoUrl && !i.item.text);
    return {
      url,
      pageOk,
      hl,
      signedIn: acct ? 'yes' : signedOut ? 'no' : 'unknown',
      account: acct,
      visible: env.isVisible(),
      itemCount: items.length,
      reachedEnd: reachedEnd(),
      structureWarning: unparsable ? 'Delete controls were found but no comment details could be read. The page layout may have changed.' : null,
    };
  }

  async function waitVisible(signal?: AbortSignal): Promise<AgentError | null> {
    const deadline = now() + 20_000;
    while (!env.isVisible()) {
      if (now() > deadline) return { error: 'hidden', message: 'The YouTube comment history window is hidden. Keep it visible (not minimized or in a background tab) and resume.' };
      await wait(500, signal);
    }
    return null;
  }

  async function loadMoreInternal(timeoutMs: number, signal?: AbortSignal): Promise<{ added: number; reachedEnd: boolean; stalled: boolean }> {
    const before = deleteButtons().length;
    if (reachedEnd()) return { added: 0, reachedEnd: true, stalled: false };
    const more = [...doc.querySelectorAll('button, [role="button"]')].find((b) => /^(load|show) more$/i.test(norm(b.textContent)));
    if (more) (more as HTMLElement).click();
    env.scrollToBottom();
    const deadline = now() + timeoutMs;
    while (now() < deadline) {
      await wait(pollMs, signal);
      const count = deleteButtons().length;
      if (count > before) return { added: count - before, reachedEnd: reachedEnd(), stalled: false };
      if (reachedEnd()) return { added: 0, reachedEnd: true, stalled: false };
      env.scrollToBottom();
    }
    return { added: 0, reachedEnd: reachedEnd(), stalled: true };
  }

  function checkAccount(expectedAccountId: string): AgentError | null {
    const a = account();
    if (!a) return { error: 'signed_out', message: 'No Google account is shown on the page.' };
    if (a.email !== expectedAccountId.toLowerCase()) return { error: 'account_mismatch', message: 'A different Google account is shown on the page.' };
    return null;
  }

  function confirmButton(): HTMLElement | null {
    for (const d of doc.querySelectorAll('[role="dialog"], [role="alertdialog"]')) {
      const b = [...d.querySelectorAll('button, [role="button"]')].find((x) => /^(delete|remove|ok|got it)$/i.test(norm(x.textContent)));
      if (b) return b as HTMLElement;
    }
    return null;
  }

  function liveRegionText(): string {
    return [...doc.querySelectorAll('[role="alert"], [role="status"], [aria-live="polite"], [aria-live="assertive"]')].map((e) => norm(e.textContent)).join(' | ');
  }

  async function find(loc: AgentLocator, maxLoads: number, signal?: AbortSignal): Promise<{ root: Element; item: AgentItem } | null> {
    let loads = 0;
    for (;;) {
      const hit = parseAll().find((x) => matches(x.item, loc));
      if (hit) return hit;
      if (loads >= maxLoads) return null;
      const r = await loadMoreInternal(8000, signal);
      loads++;
      if (r.reachedEnd && r.added === 0) {
        return parseAll().find((x) => matches(x.item, loc)) ?? null;
      }
      if (r.stalled) return null;
    }
  }

  return {
    async status(): Promise<AgentStatus> {
      return status();
    },

    /** Items rendered so far that were not yet reported (or all, after reset). */
    async collect(reset: boolean): Promise<{ items: AgentItem[]; reachedEnd: boolean; total: number; structureWarning: string | null }> {
      if (reset) reported.clear();
      const all = parseAll();
      const fresh = all.map((x) => x.item).filter((i) => !reported.has(i.commentId ?? i.fp));
      for (const i of fresh) reported.add(i.commentId ?? i.fp);
      const st = status();
      return { items: fresh, reachedEnd: st.reachedEnd, total: all.length, structureWarning: st.structureWarning };
    },

    async loadMore(timeoutMs: number, ctx?: { signal?: AbortSignal }): Promise<{ added: number; reachedEnd: boolean; stalled: boolean } | AgentError> {
      const hidden = await waitVisible(ctx?.signal);
      if (hidden) return hidden;
      return loadMoreInternal(Math.min(Math.max(timeoutMs, 1000), 30_000), ctx?.signal);
    },

    /** Locate the comment (loading more if needed) and click its delete control. */
    async deleteItem(loc: AgentLocator, expectedAccountId: string, ctx?: { signal?: AbortSignal }): Promise<{ result: 'deleted' | 'not_found'; detail: string } | AgentError> {
      const acc = checkAccount(expectedAccountId);
      if (acc) return acc;
      const hidden = await waitVisible(ctx?.signal);
      if (hidden) return hidden;
      const hit = await find(loc, 60, ctx?.signal);
      if (!hit) return { result: 'not_found', detail: 'The comment is not listed in your comment history.' };
      const btn = hit.root.querySelector(DELETE_SELECTOR) as HTMLElement | null;
      if (!btn) return { error: 'unexpected', message: 'The delete control for this comment could not be found.' };
      // Re-check identity immediately before the click.
      const acc2 = checkAccount(expectedAccountId);
      if (acc2) return acc2;
      const before = liveRegionText();
      btn.scrollIntoView?.({ block: 'center' });
      btn.click();
      const deadline = now() + 12_000;
      let confirmed = false;
      while (now() < deadline) {
        await wait(pollMs, ctx?.signal);
        const c = confirmButton();
        if (c && !confirmed) {
          c.click();
          confirmed = true;
          continue;
        }
        const live = liveRegionText();
        if (live !== before && ERROR_TEXT.test(live)) return { error: 'page_error', message: `Google reported a problem: ${live.slice(0, 160)}` };
        const gone = !hit.root.isConnected || !hit.root.querySelector(DELETE_SELECTOR) || (hit.root as HTMLElement).hidden;
        if (gone && !parseAll().some((x) => matches(x.item, loc))) {
          const ack = live !== before && SUCCESS_TEXT.test(live) ? ` Page said: "${live.slice(0, 80)}".` : '';
          return { result: 'deleted', detail: `Removed from the comment history page.${ack}` };
        }
      }
      return { error: 'unexpected', message: 'Google did not acknowledge the deletion within 12 seconds.' };
    },

    /** Is the comment currently rendered? (No loading; used for pre-checks.) */
    async locate(loc: AgentLocator): Promise<{ present: boolean }> {
      return { present: parseAll().some((x) => matches(x.item, loc)) };
    },

    /**
     * After a fresh page load: load history until every locator is either found
     * or provably absent (we have loaded past its date, or reached the end).
     */
    async findAll(locs: AgentLocator[], maxLoads: number, ctx?: { signal?: AbortSignal }): Promise<{ present: string[]; absent: string[]; unknown: string[] } | AgentError> {
      const hidden = await waitVisible(ctx?.signal);
      if (hidden) return hidden;
      const key = (l: AgentLocator) => l.commentId ?? l.fp;
      let loads = 0;
      let end = false;
      for (;;) {
        const items = parseAll().map((x) => x.item);
        const oldest = items.reduce<string | null>((acc, i) => (i.createdAt && (!acc || i.createdAt < acc) ? i.createdAt : acc), null);
        end = reachedEnd();
        const pending = locs.filter((l) => !items.some((i) => matches(i, l)));
        const unresolved = pending.filter((l) => !(end || (l.createdAt && oldest && oldest < new Date(Date.parse(l.createdAt) - 2 * 3_600_000).toISOString())));
        if (unresolved.length === 0 || loads >= maxLoads) {
          const present = locs.filter((l) => items.some((i) => matches(i, l))).map(key);
          const absent = pending.filter((l) => !unresolved.includes(l)).map(key);
          return { present, absent, unknown: unresolved.map(key) };
        }
        const r = await loadMoreInternal(8000, ctx?.signal);
        loads++;
        if (r.stalled && !r.reachedEnd) loads = maxLoads;
      }
    },
  };
}

export type YouTubeAgent = ReturnType<typeof createYouTubeAgent>;

export function isAgentError(v: unknown): v is AgentError {
  return typeof v === 'object' && v !== null && typeof (v as { error?: unknown }).error === 'string';
}
