/**
 * Settings property sheet ("Display Properties" style with OK / Cancel /
 * Apply). Used inside the Control Panel and as Firefox's options page.
 * Nothing here can bypass platform limits: pacing has a per-platform floor
 * enforced by the service, and destructive confirmations cannot be disabled.
 */
import type { DataScope, ScrubberApi } from '@ss98/core';
import type { AppSettings, PlatformDescriptor } from '@ss98/shared-types';
import { alertBox, button, checkbox, confirmBox, fieldRow, fieldset, h, icon, select, tabs } from '@ss98/ui-retro';
import { errorMessage } from '../shared/client.ts';
import { applyAppearance } from '../shared/env.ts';

const TAB_OPTIONS = [
  { value: 'queue', label: 'Task Queue' },
  { value: 'backups', label: 'Backups' },
  { value: 'log', label: 'Activity Log' },
];

export function settingsSheet(api: ScrubberApi, initial: AppSettings, platforms: PlatformDescriptor[], onClose?: () => void): HTMLElement {
  let draft: AppSettings = structuredClone(initial);
  let dirty = false;
  const applyBtn = button({ label: '&Apply', onClick: () => void save(false), disabled: true });
  const markDirty = () => {
    dirty = true;
    applyBtn.disabled = false;
  };
  const num = (get: () => number, set: (n: number) => void, opts: { min: number; max: number; step?: number; width?: string; label: string }) => {
    const i = h('input', { type: 'number', min: String(opts.min), max: String(opts.max), step: String(opts.step ?? 1), value: String(get()), aria: { label: opts.label }, style: { width: opts.width ?? '72px' } });
    i.addEventListener('change', () => {
      const n = Number(i.value);
      if (Number.isFinite(n)) {
        set(Math.min(opts.max, Math.max(opts.min, n)));
        i.value = String(get());
        markDirty();
      }
    });
    return i;
  };
  const chk = (label: string, get: () => boolean, set: (v: boolean) => void, title?: string) =>
    checkbox(label, get(), (v) => {
      set(v);
      markDirty();
    }, { title }).root;

  const minPacing = Math.max(...platforms.map((p) => p.pacing.minimumIntervalMs), 0);

  // ---------------------------------------------------------------- pages
  const general = () =>
    h(
      'div',
      {},
      fieldset(
        'Startup',
        fieldRow('Open on tab:', select([...platforms.map((p) => ({ value: p.id, label: p.name })), ...TAB_OPTIONS], draft.general.startupTab, (v) => ((draft.general.startupTab = v), markDirty()))),
        fieldRow('Default platform:', select(platforms.map((p) => ({ value: p.id, label: p.name })), draft.general.defaultPlatform, (v) => ((draft.general.defaultPlatform = v), markDirty()))),
      ),
      fieldset(
        'Confirmation',
        h('p', { class: 'muted', style: { margin: '0 0 6px' }, text: 'Destructive operations always require confirmation. For large operations you can also require typing a confirmation word.' }),
        fieldRow('Type DELETE when at least', num(() => draft.general.typedConfirmationThreshold, (n) => (draft.general.typedConfirmationThreshold = n), { min: 1, max: 100000, label: 'Typed confirmation threshold' }), { hint: 'comments are affected' }),
        chk('Ask before clearing local data', () => draft.general.confirmDataRemoval, (v) => (draft.general.confirmDataRemoval = v)),
      ),
      fieldset(
        'Dates',
        fieldRow(
          'Date format:',
          select(
            [
              { value: 'iso', label: '2026-11-27 (ISO)' },
              { value: 'us', label: '11/27/2026 (US)' },
              { value: 'eu', label: '27.11.2026 (European)' },
              { value: 'long', label: 'Nov 27, 2026' },
            ],
            draft.general.dateFormat,
            (v) => ((draft.general.dateFormat = v), markDirty()),
          ),
        ),
      ),
    );

  const processing = () =>
    h(
      'div',
      {},
      fieldset(
        'Pacing',
        fieldRow('Delay between comments:', num(() => draft.processing.pacingMs / 1000, (n) => (draft.processing.pacingMs = Math.round(n * 1000)), { min: 0.5, max: 120, step: 0.5, label: 'Seconds between comments' }), { hint: 'seconds' }),
        h('p', { class: 'muted', style: { margin: '4px 0 0' }, text: `Each platform enforces its own minimum (currently up to ${minPacing / 1000}s). Faster settings are raised to that minimum automatically. Processing favours reliability over speed.` }),
      ),
      fieldset(
        'Errors and retries',
        fieldRow('Automatic retries:', num(() => draft.processing.maxRetries, (n) => (draft.processing.maxRetries = n), { min: 0, max: 5, label: 'Automatic retries' }), { hint: 'for network errors (0–5)' }),
        fieldRow('First retry after:', num(() => draft.processing.retryBackoffMs / 1000, (n) => (draft.processing.retryBackoffMs = Math.round(n * 1000)), { min: 1, max: 120, label: 'Retry delay seconds' }), { hint: 'seconds (doubles each time)' }),
        fieldRow('Pause after', num(() => draft.processing.maxConsecutiveFailures, (n) => (draft.processing.maxConsecutiveFailures = n), { min: 1, max: 50, label: 'Consecutive failures before pausing' }), { hint: 'consecutive failures' }),
      ),
      fieldset(
        'Pause behaviour',
        chk('Wait automatically when a platform rate limit is reported', () => draft.processing.autoWaitOnRateLimit, (v) => (draft.processing.autoWaitOnRateLimit = v), 'Waits at least as long as the platform asks (up to 15 minutes) and then continues. When off, the job pauses instead.'),
        chk('Pause the running job when the Control Panel is closed', () => draft.processing.pauseWhenPanelClosed, (v) => (draft.processing.pauseWhenPanelClosed = v)),
      ),
      fieldset(
        'Queue',
        chk('Keep queued jobs across browser restarts (resuming always asks first)', () => draft.processing.persistQueue, (v) => (draft.processing.persistQueue = v)),
      ),
    );

  const backups = () =>
    h(
      'div',
      {},
      fieldset(
        'Backups',
        fieldRow(
          'Default export format:',
          select(
            [
              { value: 'html', label: 'HTML archive' },
              { value: 'json', label: 'JSON' },
              { value: 'csv', label: 'CSV' },
            ],
            draft.backups.defaultFormat,
            (v) => ((draft.backups.defaultFormat = v), markDirty()),
          ),
        ),
        chk('Remind me when no backup covers the comments I am about to change', () => draft.backups.remindBeforeDestructive, (v) => (draft.backups.remindBeforeDestructive = v)),
        chk('Save an internal snapshot automatically before each destructive job', () => draft.backups.autoSnapshotBeforeJob, (v) => (draft.backups.autoSnapshotBeforeJob = v)),
      ),
      fieldset(
        'Local data retention',
        chk('Store original comment text on this computer', () => draft.backups.storeOriginalText, (v) => (draft.backups.storeOriginalText = v), 'When off, comment text is kept in memory only while the browser is open; previews and internal backups will not have text after a restart.'),
        fieldRow('Keep activity log for', num(() => draft.backups.logRetentionDays, (n) => (draft.backups.logRetentionDays = n), { min: 1, max: 365, label: 'Log retention days' }), { hint: 'days' }),
        fieldRow('Keep finished jobs for', num(() => draft.backups.finishedJobRetentionDays, (n) => (draft.backups.finishedJobRetentionDays = n), { min: 1, max: 365, label: 'Finished job retention days' }), { hint: 'days' }),
      ),
    );

  const appearance = () =>
    h(
      'div',
      {},
      fieldset(
        'Theme',
        fieldRow(
          'Scheme:',
          select(
            [
              { value: 'classic', label: 'Classic Windows 98' },
              { value: 'high_contrast', label: 'High Contrast Black' },
            ],
            draft.appearance.theme,
            (v) => ((draft.appearance.theme = v), markDirty()),
          ),
        ),
        fieldRow(
          'Interface size:',
          select(
            [
              { value: '100', label: 'Normal (100%)' },
              { value: '125', label: 'Large (125%)' },
              { value: '150', label: 'Extra large (150%)' },
            ],
            String(draft.appearance.scale),
            (v) => ((draft.appearance.scale = Number(v) as 100 | 125 | 150), markDirty()),
          ),
        ),
      ),
      fieldset(
        'Accessibility',
        chk('Reduce animations', () => draft.appearance.reducedMotion, (v) => (draft.appearance.reducedMotion = v)),
        chk('Always show keyboard focus rectangles', () => draft.appearance.strongFocus, (v) => (draft.appearance.strongFocus = v)),
      ),
      fieldset(
        'Reddit',
        fieldRow(
          'Worker page:',
          select(
            [
              { value: 'old', label: 'Old Reddit (old.reddit.com) — lighter' },
              { value: 'new', label: 'Modern Reddit (www.reddit.com)' },
            ],
            draft.platforms.reddit.workerHost,
            (v) => ((draft.platforms.reddit.workerHost = v), markDirty()),
          ),
        ),
      ),
    );

  const clearBtn = (label: string, scope: DataScope, warning: string) =>
    button({
      label,
      iconId: 'trash',
      onClick: async () => {
        if (draft.general.confirmDataRemoval && !(await confirmBox('Clear Data', warning, { kind: 'warning', ok: 'Clear' }))) return;
        try {
          await api.clearData(scope);
          if (scope === 'settings' || scope === 'all') {
            draft = structuredClone(await api.getSettings());
            applyAppearance(draft.appearance);
          }
          await alertBox('Clear Data', 'info', 'Done.');
        } catch (e) {
          await alertBox('Clear Data', 'error', errorMessage(e));
        }
      },
    });

  const privacy = () =>
    h(
      'div',
      {},
      h('div', { class: 'callout' }, icon('shield', 16), h('div', { text: 'All data lives in this browser profile. Nothing is sent to any server operated by Social Scrubber 98 — there is none.' })),
      fieldset(
        'Remove local data',
        h(
          'div',
          { style: { display: 'grid', gridTemplateColumns: '1fr', gap: '6px', maxWidth: '320px' } },
          clearBtn('Clear Cached Comments', 'items', 'Remove all scanned comments and exclusions from this computer? (Comments on the platforms are not affected.)'),
          clearBtn('Clear Operation History', 'history', 'Remove all finished jobs and their per-comment records?'),
          clearBtn('Clear Activity Logs', 'logs', 'Delete the activity log?'),
          clearBtn('Delete Internal Backups', 'backups', 'Delete all internal backups? Files you already saved are not affected.'),
          clearBtn('Reset Application Settings', 'settings', 'Reset all settings to their defaults?'),
          clearBtn('Remove Everything', 'all', 'Remove ALL Social Scrubber 98 data from this browser (comments, history, logs, backups, settings)?'),
        ),
      ),
    );

  const pages: Record<string, () => HTMLElement> = { general, processing, backups, appearance, privacy };
  const t = tabs(
    [
      { id: 'general', label: 'General' },
      { id: 'processing', label: 'Processing' },
      { id: 'backups', label: 'Backups' },
      { id: 'appearance', label: 'Appearance' },
      { id: 'privacy', label: 'Privacy' },
    ],
    (id) => {
      while (t.panel.firstChild) t.panel.removeChild(t.panel.firstChild);
      t.panel.appendChild(pages[id]!());
    },
  );
  t.panel.style.overflow = 'auto';
  t.panel.style.minHeight = '300px';

  async function save(close: boolean): Promise<void> {
    try {
      if (dirty) {
        draft = structuredClone(await api.saveSettings(draft));
        applyAppearance(draft.appearance);
        dirty = false;
        applyBtn.disabled = true;
        t.select(t.selected());
      }
      if (close) onClose?.();
    } catch (e) {
      await alertBox('Settings', 'error', errorMessage(e));
    }
  }

  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: '8px', flex: '1', minHeight: '0', maxWidth: '640px' } },
    t.root,
    h(
      'div',
      { class: 'dialog-buttons' },
      button({ label: 'OK', variant: 'default', onClick: () => void save(true) }),
      button({
        label: 'Cancel',
        onClick: async () => {
          draft = structuredClone(await api.getSettings());
          dirty = false;
          applyBtn.disabled = true;
          t.select(t.selected());
          onClose?.();
        },
      }),
      applyBtn,
    ),
  );
}
