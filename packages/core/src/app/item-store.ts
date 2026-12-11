import {
  type ContentItem,
  type DiscoveredItem,
  type ItemLifecycle,
  type PlatformId,
  accountKeyOf,
  itemIdOf,
} from '@ss98/shared-types';
import type { Collection } from '@ss98/storage';
import type { ItemAccess } from '../engine/index.ts';
import { type Clock, LINK_HOSTS, isoNow, safeHttpUrl, safeUrl, sanitizeText, systemClock } from '../util/index.ts';

/**
 * Stores discovered comments. When original-text storage is disabled the
 * text is kept only in memory for the current session and never persisted.
 */
export class ItemStore implements ItemAccess {
  private readonly memoryText = new Map<string, string>();

  constructor(
    private readonly col: Collection<ContentItem>,
    private readonly storeText: () => boolean,
    private readonly clock: Clock = systemClock,
  ) {}

  private withText(item: ContentItem | undefined): ContentItem | undefined {
    if (!item) return item;
    if (item.text === null && this.memoryText.has(item.id)) return { ...item, text: this.memoryText.get(item.id)! };
    return item;
  }

  async get(itemId: string): Promise<ContentItem | undefined> {
    return this.withText(await this.col.get(itemId));
  }

  async getMany(itemIds: readonly string[]): Promise<(ContentItem | undefined)[]> {
    return (await this.col.getMany(itemIds)).map((i) => this.withText(i));
  }

  async listForAccount(platform: PlatformId, accountId: string): Promise<ContentItem[]> {
    const items = await this.col.where('accountKey', accountKeyOf(platform, accountId));
    return items.map((i) => this.withText(i)!);
  }

  async countForAccount(platform: PlatformId, accountId: string): Promise<number> {
    return (await this.col.where('accountKey', accountKeyOf(platform, accountId))).length;
  }

  /** Merge scan results. Returns how many items were new. */
  async upsertDiscovered(platform: PlatformId, accountId: string, found: readonly DiscoveredItem[]): Promise<{ added: number; updated: number }> {
    if (!found.length) return { added: 0, updated: 0 };
    const now = isoNow(this.clock);
    const ids = found.map((f) => itemIdOf(platform, accountId, f.nativeId));
    const existing = await this.col.getMany(ids);
    const keep = this.storeText();
    let added = 0;
    const docs: ContentItem[] = [];
    const seen = new Set<string>();
    found.forEach((f, i) => {
      const id = ids[i]!;
      if (seen.has(id)) return;
      seen.add(id);
      const prev = existing[i];
      const text = sanitizeText(f.text);
      if (text !== null) this.memoryText.set(id, text);
      if (!prev) added++;
      let lifecycle: ItemLifecycle = prev?.lifecycle ?? 'present';
      // A rescan that still finds the comment proves it is present (e.g. a failed earlier deletion).
      if (prev && prev.lifecycle === 'missing') lifecycle = 'present';
      docs.push({
        id,
        platform,
        accountId,
        accountKey: accountKeyOf(platform, accountId),
        nativeId: f.nativeId,
        contentType: f.contentType,
        text: keep ? text : null,
        textLength: text?.length ?? prev?.textLength ?? null,
        createdAt: f.createdAt ?? prev?.createdAt ?? null,
        createdAtLabel: f.createdAtLabel ?? prev?.createdAtLabel ?? null,
        permalink: safeUrl(f.permalink, LINK_HOSTS),
        meta: {
          ...f.meta,
          videoUrl: f.meta.videoUrl === undefined ? undefined : safeUrl(f.meta.videoUrl, LINK_HOSTS),
          videoTitle: f.meta.videoTitle === undefined ? undefined : sanitizeText(f.meta.videoTitle, 500),
          threadTitle: f.meta.threadTitle === undefined ? undefined : sanitizeText(f.meta.threadTitle, 500),
          channel: f.meta.channel === undefined ? undefined : sanitizeText(f.meta.channel, 200),
          title: f.meta.title === undefined ? undefined : sanitizeText(f.meta.title, 500),
          linkUrl: f.meta.linkUrl === undefined ? undefined : safeHttpUrl(f.meta.linkUrl),
          replyTo: f.meta.replyTo === undefined ? undefined : sanitizeText(f.meta.replyTo, 100),
          subreddit: f.meta.subreddit === undefined ? undefined : sanitizeText(f.meta.subreddit, 100),
        },
        ...(f.locator ? { locator: f.locator } : {}),
        discoveredAt: prev?.discoveredAt ?? now,
        lastSeenAt: now,
        lifecycle,
        lifecycleUpdatedAt: prev?.lifecycleUpdatedAt ?? null,
      });
    });
    await this.col.putMany(docs);
    return { added, updated: docs.length - added };
  }

  async setLifecycle(itemId: string, lifecycle: ItemLifecycle): Promise<void> {
    const item = await this.col.get(itemId);
    if (!item) return;
    item.lifecycle = lifecycle;
    item.lifecycleUpdatedAt = isoNow(this.clock);
    await this.col.put(item);
  }

  async clear(platform?: PlatformId): Promise<number> {
    this.memoryText.clear();
    if (!platform) {
      const n = await this.col.count();
      await this.col.clear();
      return n;
    }
    return this.col.deleteWhere('platform', platform);
  }

  /** Remove persisted comment text (when the user disables text storage). Text stays in memory this session. */
  async stripStoredText(): Promise<number> {
    const all = await this.col.all();
    const changed = all.filter((i) => i.text !== null);
    for (const i of changed) {
      this.memoryText.set(i.id, i.text!);
      i.text = null;
    }
    await this.col.putMany(changed);
    return changed.length;
  }
}
