import type { ContentItem, FilterSpec, ItemStatus } from '@ss98/shared-types';

/** An item paired with its derived processing status, as shown in lists. */
export interface ItemView {
  item: ContentItem;
  status: ItemStatus;
}

export function parseList(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function normSub(s: string): string {
  return s.replace(/^\/?r\//i, '').trim().toLowerCase();
}

/** Parse a `YYYY-MM-DD` date into the UTC ms range [start, end] for that calendar day in local time. */
function dayBounds(day: string): { start: number; end: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0).getTime();
  const end = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999).getTime();
  return { start, end };
}

/** True when a filter field is active (non-default). */
export function activeFilterFields(f: FilterSpec): string[] {
  const out: string[] = [];
  if (f.contentTypes.length) out.push('contentTypes');
  if (parseList(f.keywordsInclude).length) out.push('keywordsInclude');
  if (parseList(f.keywordsExclude).length) out.push('keywordsExclude');
  if (f.dateFrom) out.push('dateFrom');
  if (f.dateTo) out.push('dateTo');
  if (f.statuses.length) out.push('statuses');
  if (parseList(f.subreddits).length) out.push('subreddits');
  if (parseList(f.excludedSubreddits).length) out.push('excludedSubreddits');
  if (f.scoreMin !== null) out.push('scoreMin');
  if (f.scoreMax !== null) out.push('scoreMax');
  if (f.lengthMin !== null) out.push('lengthMin');
  if (f.lengthMax !== null) out.push('lengthMax');
  if (f.video.trim()) out.push('video');
  if (f.channel.trim()) out.push('channel');
  if (f.kind !== 'any') out.push('kind');
  return out;
}

export interface CompiledFilter {
  (view: ItemView): boolean;
}

/**
 * Compile a filter specification into a predicate. All active criteria must
 * match (logical AND). When metadata required by an active criterion is
 * unavailable the item is excluded unless `unknownMetadata` is `include`.
 */
export function compileFilter(f: FilterSpec): CompiledFilter {
  const includeKw = parseList(f.keywordsInclude).map((k) => k.toLowerCase());
  const excludeKw = parseList(f.keywordsExclude).map((k) => k.toLowerCase());
  const subs = new Set(parseList(f.subreddits).map(normSub));
  const exSubs = new Set(parseList(f.excludedSubreddits).map(normSub));
  const from = f.dateFrom ? dayBounds(f.dateFrom)?.start ?? null : null;
  const to = f.dateTo ? dayBounds(f.dateTo)?.end ?? null : null;
  const statuses = new Set(f.statuses);
  const video = f.video.trim().toLowerCase();
  const channel = f.channel.trim().toLowerCase();
  const unknownOk = f.unknownMetadata === 'include';
  const types = new Set(f.contentTypes);

  return ({ item, status }) => {
    if (types.size && !types.has(item.contentType)) return false;
    if (statuses.size && !statuses.has(status)) return false;

    // Posts are searched by title and body; comments by their text.
    const text = item.text === null && !item.meta.title ? null : `${item.meta.title ?? ''}\n${item.text ?? ''}`.toLowerCase();
    if (includeKw.length || excludeKw.length) {
      if (text === null) {
        if (!unknownOk) return false;
      } else {
        if (includeKw.length) {
          const hit = f.includeMode === 'all' ? includeKw.every((k) => text.includes(k)) : includeKw.some((k) => text.includes(k));
          if (!hit) return false;
        }
        if (excludeKw.some((k) => text.includes(k))) return false;
      }
    }

    if (from !== null || to !== null) {
      const t = item.createdAt ? Date.parse(item.createdAt) : NaN;
      if (Number.isNaN(t)) {
        if (!unknownOk) return false;
      } else {
        if (from !== null && t < from) return false;
        if (to !== null && t > to) return false;
      }
    }

    if (subs.size || exSubs.size) {
      const sub = item.meta.subreddit ? normSub(item.meta.subreddit) : null;
      if (sub === null) {
        if (subs.size && !unknownOk) return false;
      } else {
        if (subs.size && !subs.has(sub)) return false;
        if (exSubs.has(sub)) return false;
      }
    }

    if (f.scoreMin !== null || f.scoreMax !== null) {
      const s = item.meta.score;
      if (s === null || s === undefined) {
        if (!unknownOk) return false;
      } else {
        if (f.scoreMin !== null && s < f.scoreMin) return false;
        if (f.scoreMax !== null && s > f.scoreMax) return false;
      }
    }

    if (f.lengthMin !== null || f.lengthMax !== null) {
      const l = item.textLength;
      if (l === null) {
        if (!unknownOk) return false;
      } else {
        if (f.lengthMin !== null && l < f.lengthMin) return false;
        if (f.lengthMax !== null && l > f.lengthMax) return false;
      }
    }

    if (video) {
      const hay = `${item.meta.videoTitle ?? ''} ${item.meta.videoUrl ?? ''}`.trim().toLowerCase();
      if (!hay) {
        if (!unknownOk) return false;
      } else if (!hay.includes(video)) return false;
    }

    if (channel) {
      const c = item.meta.channel?.toLowerCase() ?? null;
      if (c === null) {
        if (!unknownOk) return false;
      } else if (!c.includes(channel)) return false;
    }

    if (f.kind !== 'any') {
      // "Top-level comments" / "Replies" only ever match comments, never posts.
      if (item.contentType === 'post') return false;
      const isReply = item.contentType === 'reply' ? true : item.meta.isReply ?? null;
      if (isReply === null) {
        if (!unknownOk) return false;
      } else if ((f.kind === 'reply') !== isReply) return false;
    }

    return true;
  };
}

export function applyFilter(views: readonly ItemView[], f: FilterSpec): ItemView[] {
  const pred = compileFilter(f);
  return views.filter(pred);
}

/** Selection helpers. Excluded items can never be selected. */
export const selection = {
  selectMatching(current: ReadonlySet<string>, matching: readonly ItemView[]): Set<string> {
    const next = new Set(current);
    for (const v of matching) if (v.status !== 'excluded') next.add(v.item.id);
    return next;
  },
  deselectMatching(current: ReadonlySet<string>, matching: readonly ItemView[]): Set<string> {
    const next = new Set(current);
    for (const v of matching) next.delete(v.item.id);
    return next;
  },
  invert(current: ReadonlySet<string>, scope: readonly ItemView[]): Set<string> {
    const next = new Set(current);
    for (const v of scope) {
      if (next.has(v.item.id)) next.delete(v.item.id);
      else if (v.status !== 'excluded') next.add(v.item.id);
    }
    return next;
  },
  /** Drop ids that no longer exist or became excluded. */
  prune(current: ReadonlySet<string>, all: readonly ItemView[]): Set<string> {
    const ok = new Set(all.filter((v) => v.status !== 'excluded').map((v) => v.item.id));
    return new Set([...current].filter((id) => ok.has(id)));
  },
};
