import { type AppSettings, type PlatformId, defaultSettings } from '@ss98/shared-types';
import type { KeyValueStore } from '@ss98/storage';
import type { PlatformRegistry } from '../registry/index.ts';
import { clamp } from '../util/index.ts';

export const SETTINGS_KEY = 'settings';
export const KNOWN_TABS = ['youtube', 'reddit', 'queue', 'backups', 'log', 'settings'] as const;

function num(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.round(clamp(n, min, max));
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function oneOf<T extends string | number>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

/**
 * Validate and clamp settings. Values that could bypass platform limits are
 * not representable: pacing is clamped to each platform's minimum at use time.
 */
export function normalizeSettings(input: unknown, platformIds: readonly PlatformId[]): AppSettings {
  const d = defaultSettings();
  const i = (typeof input === 'object' && input !== null ? input : {}) as Partial<AppSettings>;
  const g = (i.general ?? {}) as Partial<AppSettings['general']>;
  const p = (i.processing ?? {}) as Partial<AppSettings['processing']>;
  const b = (i.backups ?? {}) as Partial<AppSettings['backups']>;
  const a = (i.appearance ?? {}) as Partial<AppSettings['appearance']>;
  const r = ((i.platforms ?? {}) as Partial<AppSettings['platforms']>).reddit ?? ({} as Partial<AppSettings['platforms']['reddit']>);
  const platforms = platformIds.length ? platformIds : [d.general.defaultPlatform];
  return {
    schemaVersion: 1,
    general: {
      startupTab: oneOf(g.startupTab, [...KNOWN_TABS, ...platforms], d.general.startupTab),
      defaultPlatform: oneOf(g.defaultPlatform, platforms, platforms[0]!),
      typedConfirmationThreshold: num(g.typedConfirmationThreshold, d.general.typedConfirmationThreshold, 1, 100_000),
      confirmDataRemoval: bool(g.confirmDataRemoval, d.general.confirmDataRemoval),
      dateFormat: oneOf(g.dateFormat, ['iso', 'us', 'eu', 'long'] as const, d.general.dateFormat),
    },
    processing: {
      pacingMs: num(p.pacingMs, d.processing.pacingMs, 500, 120_000),
      maxRetries: num(p.maxRetries, d.processing.maxRetries, 0, 5),
      retryBackoffMs: num(p.retryBackoffMs, d.processing.retryBackoffMs, 1000, 120_000),
      autoWaitOnRateLimit: bool(p.autoWaitOnRateLimit, d.processing.autoWaitOnRateLimit),
      maxConsecutiveFailures: num(p.maxConsecutiveFailures, d.processing.maxConsecutiveFailures, 1, 50),
      persistQueue: bool(p.persistQueue, d.processing.persistQueue),
      pauseWhenPanelClosed: bool(p.pauseWhenPanelClosed, d.processing.pauseWhenPanelClosed),
    },
    backups: {
      defaultFormat: oneOf(b.defaultFormat, ['json', 'csv', 'html'] as const, d.backups.defaultFormat),
      remindBeforeDestructive: bool(b.remindBeforeDestructive, d.backups.remindBeforeDestructive),
      autoSnapshotBeforeJob: bool(b.autoSnapshotBeforeJob, d.backups.autoSnapshotBeforeJob),
      storeOriginalText: bool(b.storeOriginalText, d.backups.storeOriginalText),
      logRetentionDays: num(b.logRetentionDays, d.backups.logRetentionDays, 1, 365),
      finishedJobRetentionDays: num(b.finishedJobRetentionDays, d.backups.finishedJobRetentionDays, 1, 365),
    },
    appearance: {
      theme: oneOf(a.theme, ['classic', 'high_contrast'] as const, d.appearance.theme),
      scale: oneOf(a.scale, [100, 125, 150] as const, d.appearance.scale),
      reducedMotion: bool(a.reducedMotion, d.appearance.reducedMotion),
      strongFocus: bool(a.strongFocus, d.appearance.strongFocus),
    },
    platforms: {
      reddit: { workerHost: oneOf(r.workerHost, ['old', 'new'] as const, d.platforms.reddit.workerHost) },
    },
  };
}

export class SettingsManager {
  private current: AppSettings = defaultSettings();
  private readonly listeners = new Set<(s: AppSettings) => void>();

  constructor(
    private readonly kv: KeyValueStore,
    private readonly registry: PlatformRegistry,
  ) {}

  private ids(): string[] {
    return this.registry.list().map((d) => d.id);
  }

  async load(): Promise<AppSettings> {
    this.current = normalizeSettings(await this.kv.get(SETTINGS_KEY), this.ids());
    return this.current;
  }

  get(): AppSettings {
    return this.current;
  }

  onChange(fn: (s: AppSettings) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async save(next: unknown): Promise<AppSettings> {
    const prev = this.current;
    this.current = normalizeSettings(next, this.ids());
    await this.kv.set(SETTINGS_KEY, this.current);
    for (const l of this.listeners) l(this.current);
    void prev;
    return this.current;
  }

  async reset(): Promise<AppSettings> {
    return this.save({});
  }

  /** Effective pacing: the user's preference, never faster than the platform minimum. */
  pacingFor(platform: PlatformId): number {
    const min = this.registry.has(platform) ? this.registry.get(platform).pacing.minimumIntervalMs : 1000;
    return Math.max(this.current.processing.pacingMs, min);
  }
}
