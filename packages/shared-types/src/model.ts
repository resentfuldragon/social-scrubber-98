/**
 * Core data model shared by every Social Scrubber 98 edition
 * (Firefox extension today; Chromium extension and desktop app later).
 *
 * Conventions:
 *  - `null` means "this platform normally provides the value but it was not available".
 *  - `undefined` / absent means "not applicable to this platform".
 *  - All timestamps are ISO-8601 strings in UTC.
 */

/** Platform identifier. Open-ended so new adapters do not require core changes. */
export type PlatformId = string;

/**
 * Kinds of account activity. Only `comment` and `reply` are processed in the
 * initial release; the others exist so storage and the capability registry
 * do not need restructuring when posts, likes, etc. are added.
 */
export type ContentType = 'comment' | 'reply' | 'post' | 'like' | 'repost' | 'saved';

export interface AccountIdentity {
  platform: PlatformId;
  /**
   * Stable identifier used for account-safety comparisons
   * (Reddit: account id `t2_…`; Google: account email as displayed by Google).
   */
  id: string;
  /** Human-readable label for the UI, e.g. `u/example`. */
  displayName: string;
}

/** What the extension last observed about an item on the platform. */
export type ItemLifecycle = 'present' | 'edited' | 'deleted' | 'missing';

export interface ItemMetadata {
  /** Posts: headline/title (Reddit submissions). */
  title?: string | null;
  /** Posts: external link a post points to (Reddit link posts). */
  linkUrl?: string | null;
  /** Replies: who was replied to, e.g. "@someone" (X). */
  replyTo?: string | null;
  /** Reddit */
  subreddit?: string | null;
  score?: number | null;
  threadTitle?: string | null;
  /** YouTube */
  videoTitle?: string | null;
  videoUrl?: string | null;
  channel?: string | null;
  /** Shared */
  isReply?: boolean | null;
  parentId?: string | null;
  edited?: boolean | null;
}

/**
 * Opaque data an adapter needs to find the item again (fingerprints, URLs).
 * Must never contain credentials, cookies or tokens.
 */
export type ItemLocator = Record<string, string | number | boolean | null>;

/** An item as returned by a platform scan, before it is stored. */
export interface DiscoveredItem {
  nativeId: string;
  contentType: ContentType;
  text: string | null;
  createdAt: string | null;
  createdAtLabel: string | null;
  permalink: string | null;
  meta: ItemMetadata;
  locator?: ItemLocator;
}

/** A stored item belonging to a specific account. */
export interface ContentItem extends DiscoveredItem {
  /** `${platform}:${accountId}:${nativeId}` — globally unique. */
  id: string;
  platform: PlatformId;
  accountId: string;
  /** `${platform}:${accountId}` — index for per-account queries. */
  accountKey: string;
  textLength: number | null;
  discoveredAt: string;
  lastSeenAt: string;
  lifecycle: ItemLifecycle;
  lifecycleUpdatedAt: string | null;
}

export function accountKeyOf(platform: PlatformId, accountId: string): string {
  return `${platform}:${accountId}`;
}

export function itemIdOf(platform: PlatformId, accountId: string, nativeId: string): string {
  return `${platform}:${accountId}:${nativeId}`;
}

/** Reference to an item passed to adapter operations. */
export interface ItemRef {
  itemId: string;
  nativeId: string;
  accountId: string;
  contentType: ContentType;
  permalink: string | null;
  createdAt: string | null;
  locator?: ItemLocator;
}

export function toItemRef(item: ContentItem): ItemRef {
  return {
    itemId: item.id,
    nativeId: item.nativeId,
    accountId: item.accountId,
    contentType: item.contentType,
    permalink: item.permalink,
    createdAt: item.createdAt,
    ...(item.locator ? { locator: item.locator } : {}),
  };
}

/** Human-friendly noun for a content type. */
export function contentNoun(t: ContentType, count = 1): string {
  const one = t === 'post' ? 'post' : t === 'reply' ? 'reply' : t === 'like' ? 'like' : t === 'repost' ? 'repost' : t === 'saved' ? 'saved item' : 'comment';
  if (count === 1) return one;
  return one === 'reply' ? 'replies' : `${one}s`;
}

/** "3 posts and 12 comments" style summary (replies count as comments). */
export function describeItemCounts(counts: { posts: number; comments: number }): string {
  const parts: string[] = [];
  if (counts.posts) parts.push(`${counts.posts.toLocaleString()} ${contentNoun('post', counts.posts)}`);
  if (counts.comments || !parts.length) parts.push(`${counts.comments.toLocaleString()} ${contentNoun('comment', counts.comments)}`);
  return parts.join(' and ');
}
