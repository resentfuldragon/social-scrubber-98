/**
 * Control Panel entry point.
 */
import '@ss98/ui-retro/retro.css';
import './dashboard.css';
import { type Child, alertBox, h, installTooltips, menuBar, retroWindow, statusBar, tabs } from '@ss98/ui-retro';
import { ControlClient, type PortFactory, errorMessage } from '../shared/client.ts';
import { applyAppearance } from '../shared/env.ts';
import { plural } from '../shared/format.ts';
import { platformIcon } from '../shared/platform-icons.ts';
import { settingsSheet } from '../settings/settings-sheet.ts';
import { Store } from './store.ts';
import { type PlatformTab, platformTab } from './platform-tab.ts';
import { queueTab } from './queue-tab.ts';
import { backupsTab } from './backups-tab.ts';
import { logTab } from './log-tab.ts';
import { ProgressWindow, aboutDialog, attentionDialog, helpDialog, limitationsDialog, privacyDialog, welcomeDialog } from './dialogs.ts';

export async function startControlPanel(mount: HTMLElement, portFactory?: PortFactory): Promise<void> {
  installTooltips();
  const client = new ControlClient(portFactory);
  const store = new Store(client);
  try {
    await store.refreshAll();
  } catch (e) {
    mount.appendChild(h('div', { class: 'window', style: { margin: '40px auto', maxWidth: '420px' } }, h('div', { class: 'window-body' }, `Social Scrubber 98 could not start: ${errorMessage(e)}`)));
    return;
  }
  const o = store.overview!;
  applyAppearance(o.settings.appearance);

  const progressWin = new ProgressWindow(store);
  store.on('progress', () => progressWin.autoOpen());

  const platformTabs = new Map<string, PlatformTab>();
  const tabSpecs = [
    ...o.platforms.map((p) => ({ id: p.descriptor.id, label: p.descriptor.id === 'x' ? 'X (Twitter)' : p.descriptor.name, iconId: platformIcon(p.descriptor.iconId) })),
    { id: 'queue', label: 'Task Queue', iconId: 'queue' },
    { id: 'backups', label: 'Backups', iconId: 'floppy' },
    { id: 'log', label: 'Activity Log', iconId: 'notepad' },
    { id: 'settings', label: 'Settings', iconId: 'gear' },
  ];
  const pages = new Map<string, HTMLElement>();
  const page = (id: string): HTMLElement => {
    let el = pages.get(id);
    if (el) return el;
    const d = o.platforms.find((p) => p.descriptor.id === id)?.descriptor;
    if (d) {
      const t = platformTab(store, d, progressWin);
      platformTabs.set(id, t);
      el = t.root;
    } else if (id === 'queue') el = queueTab(store, progressWin);
    else if (id === 'backups') el = backupsTab(store);
    else if (id === 'log') el = logTab(store);
    else el = settingsSheet(client.api, o.settings, o.platforms.map((p) => p.descriptor), () => select(o.settings.general.defaultPlatform));
    el.style.flex = '1';
    el.style.minHeight = '0';
    pages.set(id, el);
    return el;
  };
  const hashTab = location.hash.replace('#', '');
  const initial = tabSpecs.some((t) => t.id === hashTab) ? hashTab : o.settings.general.startupTab;
  const t = tabs(
    tabSpecs,
    (id) => {
      for (const [k, el] of pages) el.hidden = k !== id;
      const el = page(id);
      if (!el.isConnected) t.panel.appendChild(el);
      el.hidden = false;
      el.style.display = 'flex';
      if (location.hash !== `#${id}`) history.replaceState(null, '', `#${id}`);
      renderStatus();
    },
    initial,
  );
  const select = (id: string) => t.select(id);
  window.addEventListener('hashchange', () => {
    const id = location.hash.replace('#', '');
    if (tabSpecs.some((x) => x.id === id) && id !== t.selected()) select(id);
  });

  const currentPlatform = (): PlatformTab | undefined => platformTabs.get(t.selected()) ?? platformTabs.get(o.settings.general.defaultPlatform);
  const withPlatform = (fn: (p: PlatformTab) => void) => () => {
    const id = o.platforms.some((p) => p.descriptor.id === t.selected()) ? t.selected() : o.settings.general.defaultPlatform;
    select(id);
    const p = platformTabs.get(id) ?? currentPlatform();
    if (p) fn(p);
  };

  // ------------------------------------------------------------- menu
  const menus = menuBar([
    {
      label: '&File',
      items: [
        { label: '&Export Backup…', shortcut: 'Ctrl+S', onSelect: withPlatform((p) => p.exportBackup()) },
        { label: 'Export Activity &Log…', onSelect: () => select('log') },
        'separator',
        { label: '&Close', onSelect: () => window.close() },
      ],
    },
    {
      label: '&Edit',
      items: [
        { label: 'Select &All Matching', onSelect: withPlatform((p) => p.selectAll()) },
        { label: '&Deselect All', onSelect: withPlatform((p) => p.deselectAll()) },
        { label: '&Invert Selection', onSelect: withPlatform((p) => p.invert()) },
        'separator',
        { label: '&Reset Filters', onSelect: withPlatform((p) => p.resetFilters()) },
        { label: 'E&xclude Selected…', onSelect: withPlatform((p) => p.excludeSelected()) },
      ],
    },
    {
      label: '&Tools',
      items: [
        { label: '&Scan', onSelect: withPlatform((p) => p.scan('full')) },
        { label: '&Refresh', shortcut: 'F5', onSelect: withPlatform((p) => p.scan('refresh')) },
        { label: '&Check Sign-in', onSelect: withPlatform((p) => p.checkAuth()) },
        'separator',
        { label: '&Task Queue', onSelect: () => select('queue') },
        { label: '&Backups', onSelect: () => select('backups') },
        { label: '&Options…', onSelect: () => select('settings') },
      ],
    },
    {
      label: '&View',
      items: [
        ...tabSpecs.map((s) => ({ label: s.label, onSelect: () => select(s.id), checked: () => t.selected() === s.id })),
        'separator' as const,
        { label: 'Show &Progress Window', onSelect: () => progressWin.show(store.progress?.jobId ?? store.jobs[0]?.id), disabled: () => !store.progress && !store.jobs.length },
        { label: 'High &Contrast', checked: () => store.overview?.settings.appearance.theme === 'high_contrast', onSelect: () => void toggleAppearance((a) => (a.theme = a.theme === 'classic' ? 'high_contrast' : 'classic')) },
        { label: 'Reduce &Animations', checked: () => !!store.overview?.settings.appearance.reducedMotion, onSelect: () => void toggleAppearance((a) => (a.reducedMotion = !a.reducedMotion)) },
      ],
    },
    {
      label: '&Help',
      items: [
        { label: '&Help Topics', shortcut: 'F1', onSelect: () => helpDialog() },
        { label: '&Known Limitations', onSelect: () => limitationsDialog(store.overview!) },
        { label: '&Privacy Information', onSelect: () => privacyDialog() },
        'separator',
        { label: '&About Social Scrubber 98', onSelect: () => aboutDialog(store.overview!) },
      ],
    },
  ]);

  async function toggleAppearance(fn: (a: (typeof o.settings)['appearance']) => void): Promise<void> {
    const s = structuredClone(store.overview!.settings);
    fn(s.appearance);
    try {
      await client.api.saveSettings(s);
    } catch (e) {
      await alertBox('Settings', 'error', errorMessage(e));
    }
  }

  // ------------------------------------------------------------- status
  const status = statusBar([{ id: 'main' }, { id: 'items', width: '170px', fixed: true }, { id: 'engine', width: '230px', fixed: true }]);
  function renderStatus(): void {
    const id = t.selected();
    const listing = store.items.get(id);
    status.set('main', store.connected ? (listing ? `${store.platform(id)?.descriptor.name ?? ''}: ${listing.account ? listing.account.displayName : 'no account scanned yet'}` : 'Ready') : 'Reconnecting to the background service…');
    status.set('items', listing ? `${plural(listing.items.length, 'object')}, ${store.selected(id).size} selected` : '');
    const p = store.progress;
    const active = store.jobs.filter((j) => j.state === 'pending' || j.state === 'paused' || j.state === 'requires_attention' || j.state === 'running').length;
    const needs = store.jobs.filter((j) => j.state === 'requires_attention' || (j.state === 'paused' && j.pause?.reason !== 'user')).length;
    const content: Child = p ? `${p.stageLabel} (${p.percent}%)` : needs ? `${needs} job(s) need attention` : `Idle${active ? ` — ${active} queued or paused` : ''}`;
    status.set('engine', content);
  }
  for (const topic of ['overview', 'items', 'selection', 'progress', 'connection', 'jobs'] as const) store.on(topic, renderStatus);

  // ------------------------------------------------------------- window
  let maximized = true;
  const win = retroWindow(
    {
      title: 'Social Scrubber 98 - Control Panel',
      iconId: 'app16',
      help: () => helpDialog(),
      maximize: () => {
        maximized = !maximized;
        win.setMaximized(maximized);
        document.body.classList.toggle('restored', !maximized);
      },
      maximized,
      close: () => window.close(),
      class: 'main-window',
    },
    menus,
    t.root,
    status.root,
  );
  mount.appendChild(win.root);

  store.onAttention = (job) => attentionDialog(store, job, () => select('queue'));

  document.addEventListener('keydown', (e) => {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement;
    if (e.key === 'F5') {
      e.preventDefault();
      withPlatform((p) => p.scan('refresh'))();
    } else if (e.key === 'F1') {
      e.preventDefault();
      helpDialog();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !typing) {
      e.preventDefault();
      withPlatform((p) => p.exportBackup())();
    }
  });

  renderStatus();
  if (location.hash === '#welcome') {
    history.replaceState(null, '', `#${initial}`);
    await welcomeDialog();
  }
  // Interrupted jobs from a previous session: tell the user right away.
  const interrupted = store.jobs.find((j) => j.requiresConfirmation);
  if (interrupted) attentionDialog(store, interrupted, () => select('queue'));
}
