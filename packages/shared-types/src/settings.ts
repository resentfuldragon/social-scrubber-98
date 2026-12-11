export type BackupFormat = 'json' | 'csv' | 'html';
export type DateFormat = 'iso' | 'us' | 'eu' | 'long';

export interface AppSettings {
  schemaVersion: 1;
  general: {
    /** Tab id shown when the Control Panel opens. */
    startupTab: string;
    defaultPlatform: string;
    /** Operations affecting at least this many comments require typing the word DELETE (or SCRAMBLE). */
    typedConfirmationThreshold: number;
    /** Ask before clearing local data. */
    confirmDataRemoval: boolean;
    dateFormat: DateFormat;
  };
  processing: {
    /** Delay between items. Clamped to each platform's documented minimum. */
    pacingMs: number;
    /** Automatic retries for transient failures (network) before pausing. */
    maxRetries: number;
    retryBackoffMs: number;
    /** Wait out platform rate limits automatically (never shorter than the platform requests). */
    autoWaitOnRateLimit: boolean;
    /** Pause the job after this many consecutive failures. */
    maxConsecutiveFailures: number;
    /** Keep queues across browser restarts. When false, interrupted jobs are canceled on startup. */
    persistQueue: boolean;
    /** Pause the running job when the Control Panel window is closed. */
    pauseWhenPanelClosed: boolean;
  };
  backups: {
    defaultFormat: BackupFormat;
    /** Show a reminder in the confirmation dialog when no backup covers the selection. */
    remindBeforeDestructive: boolean;
    /** Keep an internal snapshot of affected comments before each destructive job. */
    autoSnapshotBeforeJob: boolean;
    /** Persist original comment text locally. When false, text is kept in memory only. */
    storeOriginalText: boolean;
    logRetentionDays: number;
    finishedJobRetentionDays: number;
  };
  appearance: {
    theme: 'classic' | 'high_contrast';
    /** Percent. */
    scale: 100 | 125 | 150;
    reducedMotion: boolean;
    /** Always show keyboard focus outlines. */
    strongFocus: boolean;
  };
  platforms: {
    reddit: {
      /** Page hosting the worker tab. Both share the same login session. */
      workerHost: 'old' | 'new';
    };
  };
}

export function defaultSettings(): AppSettings {
  return {
    schemaVersion: 1,
    general: {
      startupTab: 'youtube',
      defaultPlatform: 'youtube',
      typedConfirmationThreshold: 100,
      confirmDataRemoval: true,
      dateFormat: 'iso',
    },
    processing: {
      pacingMs: 2500,
      maxRetries: 3,
      retryBackoffMs: 5000,
      autoWaitOnRateLimit: true,
      maxConsecutiveFailures: 5,
      persistQueue: true,
      pauseWhenPanelClosed: false,
    },
    backups: {
      defaultFormat: 'html',
      remindBeforeDestructive: true,
      autoSnapshotBeforeJob: true,
      storeOriginalText: true,
      logRetentionDays: 30,
      finishedJobRetentionDays: 30,
    },
    appearance: {
      theme: 'classic',
      scale: 100,
      reducedMotion: false,
      strongFocus: false,
    },
    platforms: {
      reddit: { workerHost: 'old' },
    },
  };
}
