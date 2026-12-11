import { BACKUP_DISCLAIMER, type ExclusionRecord } from '@ss98/core';
import type { BackupFormat, BackupMeta } from '@ss98/shared-types';
import { alertBox, button, confirmBox, h, icon, listView, separator, setText, toolbar } from '@ss98/ui-retro';
import type { Store } from './store.ts';
import { errorMessage } from '../shared/client.ts';
import { saveFile } from '../shared/env.ts';
import { formatDate, plural } from '../shared/format.ts';

export function backupsTab(store: Store): HTMLElement {
  let selected: BackupMeta | null = null;
  const fmt = () => store.overview?.settings.general.dateFormat ?? 'iso';
  const exportAs = (f: BackupFormat) => async () => {
    if (!selected) return;
    try {
      saveFile(await store.client.api.exportBackup(selected.id, f));
    } catch (e) {
      await alertBox('Export', 'error', errorMessage(e));
    }
  };
  const bJson = button({ label: 'Export &JSON', iconId: 'floppy', variant: 'compact', onClick: exportAs('json') });
  const bCsv = button({ label: 'Export &CSV', iconId: 'floppy', variant: 'compact', onClick: exportAs('csv') });
  const bHtml = button({ label: 'Export &HTML Archive', iconId: 'floppy', variant: 'compact', onClick: exportAs('html') });
  const bDel = button({
    label: '&Delete',
    iconId: 'trash',
    variant: 'compact',
    onClick: async () => {
      if (!selected) return;
      if (!(await confirmBox('Delete Backup', `Delete the internal backup "${selected.label}"? Files you already saved are not affected.`, { kind: 'warning', ok: 'Delete' }))) return;
      await store.client.api.deleteBackup(selected.id);
      selected = null;
      render();
    },
  });

  const list = listView<BackupMeta>({
    ariaLabel: 'Internal backups',
    columns: [
      { id: 'created', label: 'Created', width: 130, render: (b) => formatDate(b.createdAt, fmt()), sortValue: (b) => b.createdAt },
      { id: 'label', label: 'Description', width: 200, flex: true, render: (b) => b.label, sortValue: (b) => b.label },
      { id: 'platform', label: 'Platform', width: 80, render: (b) => store.platform(b.platform)?.descriptor.name ?? b.platform },
      { id: 'account', label: 'Account', width: 140, render: (b) => b.accountName },
      { id: 'count', label: 'Comments', width: 76, align: 'right', render: (b) => b.itemCount.toLocaleString(), sortValue: (b) => b.itemCount },
      { id: 'reason', label: 'Type', width: 110, render: (b) => (b.reason === 'pre_job' ? 'Automatic' : 'Manual / export') },
    ],
    rowKey: (b) => b.id,
    onFocusChange: (b) => {
      selected = b;
      render();
    },
    rowClass: (b) => (selected?.id === b.id ? 'selected' : null),
    emptyText: 'No internal backups. Use "Export Backup…" on a platform tab, or enable automatic snapshots in Settings.',
  });
  list.setSort('created', 'desc');

  const textNote = h('p', { class: 'muted', style: { margin: '0' } });

  // ----- exclusions (protected comments and subreddits)
  let exclusions: ExclusionRecord[] = [];
  let selEx: ExclusionRecord | null = null;
  const exList = listView<ExclusionRecord>({
    ariaLabel: 'Exclusions',
    columns: [
      { id: 'type', label: 'Type', width: 90, render: (e) => (e.type === 'item' ? 'Comment' : e.type === 'subreddit' ? 'Subreddit' : 'Channel') },
      { id: 'platform', label: 'Platform', width: 80, render: (e) => store.platform(e.platform)?.descriptor.name ?? e.platform },
      { id: 'label', label: 'Excluded', width: 200, flex: true, render: (e) => e.label, sortValue: (e) => e.label },
    ],
    rowKey: (e) => e.id,
    onFocusChange: (e) => {
      selEx = e;
      exList.refresh();
      removeEx.disabled = !e;
    },
    rowClass: (e) => (selEx?.id === e.id ? 'selected' : null),
    emptyText: 'No exclusions. Right-click a comment to exclude it or its subreddit.',
  });
  const removeEx = button({
    label: 'Remove Exclusion',
    variant: 'compact',
    disabled: true,
    onClick: async () => {
      if (!selEx) return;
      await store.client.api.removeExclusions([selEx.id]);
      selEx = null;
      await loadExclusions();
    },
  });
  async function loadExclusions(): Promise<void> {
    const all: ExclusionRecord[] = [];
    for (const p of store.overview?.platforms ?? []) all.push(...(await store.client.api.listExclusions(p.descriptor.id)));
    exclusions = all;
    exList.setRows(exclusions);
  }

  function render(): void {
    list.setRows(store.backups);
    for (const b of [bJson, bCsv, bHtml, bDel]) b.disabled = !selected;
    const s = store.overview?.settings.backups;
    setText(
      textNote,
      s?.storeOriginalText === false
        ? 'Original comment text storage is OFF: new internal backups are not kept, only exported files you save yourself.'
        : `Automatic snapshots before destructive jobs are ${s?.autoSnapshotBeforeJob ? 'ON' : 'OFF'}. Backups stay in this browser profile and are never uploaded.`,
    );
  }

  store.on('backups', render);
  store.on('overview', render);
  store.on('items', () => void loadExclusions());
  render();
  void loadExclusions();

  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: '6px', flex: '1', minHeight: '0' } },
    h('div', { class: 'callout' }, icon('floppy', 16), h('div', { text: BACKUP_DISCLAIMER })),
    textNote,
    toolbar(bHtml, bJson, bCsv, separator(), bDel),
    h('div', { style: { display: 'flex', flexDirection: 'column', flex: '1', minHeight: '150px' } }, list.root),
    h('fieldset', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minHeight: '160px', flex: '0.8' } }, h('legend', { text: 'Excluded comments and subreddits (never processed)' }), h('div', { style: { display: 'flex', flexDirection: 'column', flex: '1', minHeight: '100px' } }, exList.root), h('div', { class: 'button-row' }, removeEx, h('span', { class: 'muted', text: `${plural(exclusions.length, 'exclusion')}` }))),
  );
}
