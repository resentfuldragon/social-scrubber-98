/**
 * Platform dashboard, generated from the platform descriptor so new
 * platforms get a working tab without UI changes: available operations,
 * filter fields and list columns all come from the capability registry.
 */
import { type ItemView, SCRAMBLE_SIGNATURE, applyFilter, selection } from '@ss98/core';
import {
  type FilterSpec,
  type ItemStatus,
  type OperationKind,
  type PlatformDescriptor,
  type ReplacementSpec,
  ITEM_STATUS_LABELS,
  OPERATION_LABELS,
  emptyFilter,
} from '@ss98/shared-types';
import {
  type Column,
  alertBox,
  button,
  checkbox,
  confirmBox,
  fieldset,
  h,
  icon,
  listView,
  messageBox,
  progressBar,
  radioGroup,
  select,
  separator,
  setChildren,
  setText,
  showContextMenu,
  toolbar,
  accelLabel,
} from '@ss98/ui-retro';
import type { Store } from './store.ts';
import { type ProgressWindow, confirmOperation, resumeWithConfirmation, safeLink, showItemDetails } from './dialogs.ts';
import { errorMessage } from '../shared/client.ts';
import { hasSitePermission, requestSitePermission, saveFile } from '../shared/env.ts';
import { platformIcon } from '../shared/platform-icons.ts';
import { formatDate, plural } from '../shared/format.ts';

const STATUS_ICON: Partial<Record<ItemStatus, string>> = { completed: 'check', failed: 'cross', partial: 'warning', queued: 'hourglass', excluded: 'shield', deleted_elsewhere: 'trash' };

export interface PlatformTab {
  root: HTMLElement;
  scan(mode: 'full' | 'refresh'): void;
  selectAll(): void;
  deselectAll(): void;
  invert(): void;
  resetFilters(): void;
  exportBackup(): void;
  excludeSelected(): void;
  checkAuth(): void;
}

export function platformTab(store: Store, d: PlatformDescriptor, progressWin: ProgressWindow): PlatformTab {
  const id = d.id;
  const settings = () => store.overview!.settings;
  let views: ItemView[] = [];
  let shown: ItemView[] = [];
  let operation: OperationKind = d.operations[0] ?? 'delete';
  let replacement: ReplacementSpec = { mode: 'words', wordsLength: 'match' };
  let deleteIfEditRefused = false;

  // ------------------------------------------------------------ targets
  const multiTarget = d.targets.length > 1;
  const targetTypes = (t: string) => (t === 'all' ? d.targets.flatMap((x) => x.contentTypes) : d.targets.find((x) => x.id === t)?.contentTypes ?? []);
  /** Lower-case plural noun for the current target, e.g. "comments", "posts", "posts and comments". */
  const noun = (): string => {
    const t = store.target(id);
    if (t === 'all') return d.targets.map((x) => x.label.toLowerCase()).join(' and ');
    return d.targets.find((x) => x.id === t)?.label.toLowerCase() ?? 'items';
  };
  const inTarget = (v: ItemView): boolean => targetTypes(store.target(id)).includes(v.item.contentType);
  const itemText = (v: ItemView): string | null =>
    v.item.contentType === 'post' ? [v.item.meta.title, v.item.text].filter((x) => x).join(' — ') || (v.item.meta.linkUrl ?? '') : v.item.text;
  let permissionOk = true;

  // ------------------------------------------------------------- header
  const accountText = h('span', {});
  const accessBtn = button({ label: '&Grant Access…', iconId: 'shield', onClick: () => void grantAccess(), title: `Allow Social Scrubber 98 to work on ${d.integration.hostPermissions.join(', ')}` });
  const authBtn = button({ label: 'Check &Sign-in', iconId: 'magnifier', onClick: () => void checkAuth() });
  const header = h(
    'div',
    { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
    icon(platformIcon(d.iconId), 32),
    h('div', { style: { flex: '1', minWidth: '220px' } }, h('div', { style: { fontSize: '14px', fontWeight: 'bold' }, text: d.name }), accountText),
    accessBtn,
    authBtn,
  );

  // ------------------------------------------------------------ summary
  const stat = (label: string) => {
    const v = h('b', { text: '0' });
    return { el: h('div', { class: 'status-bar-field' }, `${label}: `, v), v };
  };
  const sDisc = stat('Discovered');
  const sSel = stat('Selected');
  const sProc = stat('Processed');
  const sOk = stat('Successful');
  const sFail = stat('Failed');
  const summary = h('div', { class: 'status-bar', style: { marginTop: '0' }, aria: { label: `${d.name} summary` } }, sDisc.el, sSel.el, sProc.el, sOk.el, sFail.el);

  // ------------------------------------------------------------ toolbar
  const scanBtn = button({ label: 'S&can', iconId: 'magnifier', onClick: () => scan('full'), title: 'Read your full history of the targeted items from the platform' });
  const refreshBtn = button({ label: '&Refresh', iconId: 'refresh', onClick: () => scan('refresh'), title: 'Check sign-in and fetch only new comments' });
  const cancelScanBtn = button({ label: 'Cancel Scan', iconId: 'stop', onClick: () => void store.client.api.cancelScan(id), variant: 'compact' });
  const tb = toolbar(
    scanBtn,
    refreshBtn,
    cancelScanBtn,
    separator(),
    button({ label: 'Select &All', onClick: () => selectAll(), variant: 'compact', title: 'Select every comment that matches the filters' }),
    button({ label: '&Deselect All', onClick: () => deselectAll(), variant: 'compact' }),
    button({ label: '&Invert', onClick: () => invert(), variant: 'compact', title: 'Invert the selection within the comments that match the filters' }),
    separator(),
    button({ label: 'Pre&view…', iconId: 'document', onClick: () => previewSelection(), variant: 'compact', title: 'Preview the selected items' }),
    button({ label: '&Export Backup…', iconId: 'floppy', onClick: () => exportBackup(), variant: 'compact' }),
    button({ label: 'E&xclude', iconId: 'shield', onClick: () => excludeSelected(), variant: 'compact', title: 'Protect the selected items from all operations' }),
  );

  const scanLine = h('div', { class: 'field-row', hidden: true });
  const scanBar = progressBar('Scan progress');
  scanBar.set(null);
  scanBar.root.style.width = '160px';
  const scanLabel = h('span', {});
  const scanIcon = h('span', { style: { display: 'inline-flex' } });
  scanLine.append(scanIcon, scanLabel, scanBar.root);
  const noticeLine = h('div', { class: 'callout', hidden: true });

  // ---------------------------------------------------------- operation
  const opRadios = radioGroup<OperationKind>(
    `${id}-op`,
    d.operations.map((o) => ({ value: o, label: OPERATION_LABELS[o] })),
    operation,
    (v) => {
      operation = v;
      renderOperation();
    },
    { label: 'Operation', inline: true },
  );
  const wordsLen = select<'match' | 'short' | 'medium' | 'long'>(
    [
      { value: 'match', label: 'Match original length' },
      { value: 'short', label: 'Short' },
      { value: 'medium', label: 'Medium' },
      { value: 'long', label: 'Long' },
    ],
    'match',
    (v) => (replacement = { ...replacement, wordsLength: v }),
    'Random words length',
  );
  const customText = h('input', { type: 'text', placeholder: 'Replacement text', aria: { label: 'Custom replacement text' }, style: { flex: '1', minWidth: '160px' } });
  customText.addEventListener('input', () => (replacement = { ...replacement, customText: customText.value }));
  const replRadios = radioGroup<'words' | 'custom'>(
    `${id}-repl`,
    [
      { value: 'words', label: 'Random words (generated locally)' },
      { value: 'custom', label: 'Custom text:' },
    ],
    'words',
    (v) => {
      replacement = { ...replacement, mode: v };
      renderOperation();
    },
    { label: 'Replacement text', inline: true },
  );
  const fallback = checkbox('If a comment cannot be overwritten (archived/locked), delete it anyway', false, (v) => (deleteIfEditRefused = v));
  const replBox = h('div', { class: 'field-row', style: { flexWrap: 'wrap' } }, replRadios.root, wordsLen, customText);
  const startBtn = button({ label: '&Start Operation…', iconId: 'play', onClick: () => void start(), variant: 'default' });
  const pauseBtn = button({ label: '&Pause', iconId: 'pause', onClick: () => void pauseActive(), variant: 'compact' });
  const resumeBtn = button({ label: 'Res&ume', iconId: 'play', onClick: () => void resumeActive(), variant: 'compact' });
  const stopBtn = button({ label: 'S&top', iconId: 'stop', onClick: () => void stopActive(), variant: 'compact' });
  const opBox = fieldset(
    'Operation',
    h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } }, opRadios.root, h('div', { style: { flex: '1' } }), startBtn, pauseBtn, resumeBtn, stopBtn),
    replBox,
    fallback.root,
  );
  const opNote = h('p', { class: 'muted', style: { margin: '4px 0 0' } });
  opBox.appendChild(opNote);

  function renderOperation(): void {
    const scr = operation === 'scramble' || operation === 'scramble_delete';
    replBox.hidden = !scr;
    fallback.root.hidden = operation !== 'scramble_delete';
    wordsLen.disabled = replacement.mode !== 'words';
    customText.disabled = replacement.mode !== 'custom';
    setText(
      opNote,
      operation === 'delete'
        ? `Permanently deletes the selected ${noun()}, verifying each deletion. ${d.capabilities.edit !== 'supported' ? `${d.name} items can only be deleted.` : ''}`
        : operation === 'scramble'
          ? `Overwrites the selected ${noun()} with replacement text ending in "${SCRAMBLE_SIGNATURE}", then verifies the new text on the platform. They stay published.${store.target(id) !== 'comments' && d.targets.some((t) => t.id === 'posts') ? ' Only the body of text posts can be overwritten; titles and link posts cannot.' : ''}`
          : `Overwrites each item with replacement text ending in "${SCRAMBLE_SIGNATURE}", verifies the overwrite, then deletes it and verifies the deletion. This does not guarantee removal from third-party archives.`,
    );
  }

  // ------------------------------------------------------------ filters
  const fRefs = new Map<string, HTMLInputElement | HTMLSelectElement>();
  const matchCount = h('div', { class: 'muted', style: { margin: '4px 0' } });
  const fIn = (key: keyof FilterSpec, label: string, type = 'text', placeholder = ''): HTMLDivElement => {
    const input = h('input', { type, placeholder, aria: { label } });
    if (type === 'number') input.style.width = '64px';
    input.addEventListener('input', () => updateFilter());
    fRefs.set(key, input);
    return h('div', { class: 'field-row stacked' }, h('label', { text: label }), input);
  };
  const statusSel = select<'' | ItemStatus>(
    [{ value: '', label: 'Any status' }, ...(Object.keys(ITEM_STATUS_LABELS) as ItemStatus[]).map((s) => ({ value: s, label: ITEM_STATUS_LABELS[s] }))],
    '',
    () => updateFilter(),
    'Processing status',
  );
  fRefs.set('statuses', statusSel);
  const kindSel = select<'any' | 'comment' | 'reply'>(
    [
      { value: 'any', label: 'Any type' },
      { value: 'comment', label: 'Top-level comments' },
      { value: 'reply', label: 'Replies only' },
    ],
    'any',
    () => updateFilter(),
    'Comment type',
  );
  fRefs.set('kind', kindSel);
  const modeSel = select<'any' | 'all'>(
    [
      { value: 'any', label: 'any keyword' },
      { value: 'all', label: 'all keywords' },
    ],
    'any',
    () => updateFilter(),
    'Keyword match mode',
  );
  fRefs.set('includeMode', modeSel);
  const unknownBox = checkbox('Include comments whose metadata is unavailable', false, () => updateFilter(), { title: 'By default, comments missing a date/score/etc. are left out when that filter is active.' });
  const olderDays = h('input', { type: 'number', min: '0', aria: { label: 'Older than N days' }, style: { width: '56px' } });
  olderDays.addEventListener('change', () => {
    const n = Number(olderDays.value);
    if (!Number.isFinite(n) || n <= 0) return;
    const dt = new Date(Date.now() - n * 86_400_000);
    (fRefs.get('dateTo') as HTMLInputElement).value = dt.toISOString().slice(0, 10);
    updateFilter();
  });
  const ff = new Set(d.filterFields);
  const filterPanel = h(
    'div',
    { class: 'native-scroll', style: { width: '220px', flex: 'none', overflow: 'auto', padding: '2px 4px 4px 0' }, role: 'search', aria: { label: `${d.name} filters` } },
    fieldset('Text', fIn('keywordsInclude', 'Containing (comma separated):'), h('div', { class: 'field-row' }, h('label', { text: 'Match' }), modeSel), fIn('keywordsExclude', 'Not containing:')),
    fieldset('Date', fIn('dateFrom', 'Newer than (from):', 'date'), fIn('dateTo', 'Older than (to):', 'date'), h('div', { class: 'field-row' }, 'Older than', olderDays, 'days')),
    fieldset(
      'Properties',
      h('div', { class: 'field-row stacked' }, h('label', { text: 'Status:' }), statusSel),
      ff.has('kind') ? h('div', { class: 'field-row stacked' }, h('label', { text: 'Type:' }), kindSel) : null,
      ff.has('subreddit') ? fIn('subreddits', 'In subreddits:', 'text', 'e.g. pics, news') : null,
      ff.has('excludedSubreddits') ? fIn('excludedSubreddits', 'Not in subreddits:') : null,
      ff.has('video') ? fIn('video', 'Video title or URL contains:') : null,
      ff.has('channel') ? fIn('channel', 'Channel contains:') : null,
      ff.has('score') ? h('div', { class: 'field-row' }, 'Score', fIn('scoreMin', 'min', 'number').lastChild as HTMLElement, 'to', fIn('scoreMax', 'max', 'number').lastChild as HTMLElement) : null,
      ff.has('length') ? h('div', { class: 'field-row' }, 'Length', fIn('lengthMin', 'min', 'number').lastChild as HTMLElement, 'to', fIn('lengthMax', 'max', 'number').lastChild as HTMLElement) : null,
    ),
    h('div', { style: { marginTop: '6px' } }, unknownBox.root),
    matchCount,
    h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
      button({ label: 'Select Matching', onClick: () => selectAll() }),
      button({ label: 'Deselect Matching', onClick: () => deselectMatching() }),
      button({ label: 'Reset Filters', onClick: () => resetFilters() }),
    ),
  );

  function readFilter(): FilterSpec {
    const f = emptyFilter();
    const val = (k: string) => (fRefs.get(k)?.value ?? '').trim();
    const num = (k: string) => (val(k) === '' ? null : Number(val(k)));
    f.keywordsInclude = val('keywordsInclude');
    f.keywordsExclude = val('keywordsExclude');
    f.includeMode = (val('includeMode') || 'any') as 'any' | 'all';
    f.dateFrom = val('dateFrom') || null;
    f.dateTo = val('dateTo') || null;
    const st = val('statuses');
    f.statuses = st ? [st as ItemStatus] : [];
    f.subreddits = val('subreddits');
    f.excludedSubreddits = val('excludedSubreddits');
    f.scoreMin = num('scoreMin');
    f.scoreMax = num('scoreMax');
    f.lengthMin = num('lengthMin');
    f.lengthMax = num('lengthMax');
    f.video = val('video');
    f.channel = val('channel');
    f.kind = (val('kind') || 'any') as FilterSpec['kind'];
    f.unknownMetadata = unknownBox.input.checked ? 'include' : 'exclude';
    f.contentTypes = store.target(id) === 'all' ? [] : targetTypes(store.target(id));
    return f;
  }

  /** Apply a one-field filter from the list's context menu. */
  function quickFilter(key: 'subreddits' | 'video', value: string): void {
    const el = fRefs.get(key);
    if (el) el.value = value;
    updateFilter();
  }

  function updateFilter(): void {
    store.setFilter(id, readFilter());
  }

  // ------------------------------------------------------------- list
  const ctxLabel = d.contextLabel;
  const colDefs: Record<string, Column<ItemView>> = {
    preview: {
      id: 'preview',
      label: 'Text',
      width: 220,
      flex: true,
      render: (v) => {
        const t = itemText(v);
        return t === null ? '(text not stored)' : t.replace(/\s+/g, ' ') || '(no text)';
      },
      sortValue: (v) => itemText(v)?.toLowerCase() ?? null,
    },
    date: { id: 'date', label: 'Date', width: 120, render: (v) => (v.item.createdAt ? formatDate(v.item.createdAt, settings().general.dateFormat) : v.item.createdAtLabel ?? 'unavailable'), sortValue: (v) => v.item.createdAt },
    context: {
      id: 'context',
      label: ctxLabel,
      width: 140,
      render: (v) => (v.item.meta.subreddit ? `r/${v.item.meta.subreddit}` : v.item.meta.videoTitle ?? v.item.meta.replyTo ?? (v.item.contentType === 'post' ? '—' : 'unavailable')),
      sortValue: (v) => (v.item.meta.subreddit ?? v.item.meta.videoTitle ?? v.item.meta.replyTo ?? '').toLowerCase() || null,
    },
    score: { id: 'score', label: 'Score', width: 56, align: 'right', render: (v) => (typeof v.item.meta.score === 'number' ? String(v.item.meta.score) : '–'), sortValue: (v) => (typeof v.item.meta.score === 'number' ? v.item.meta.score : null) },
    kind: {
      id: 'kind',
      label: 'Type',
      width: 64,
      render: (v) => (v.item.contentType === 'post' ? 'Post' : v.item.contentType === 'reply' || v.item.meta.isReply ? 'Reply' : v.item.meta.isReply === null ? '?' : 'Comment'),
      sortValue: (v) => v.item.contentType,
    },
    channel: { id: 'channel', label: 'Channel', width: 120, render: (v) => v.item.meta.channel ?? 'unavailable', sortValue: (v) => v.item.meta.channel ?? null },
    status: {
      id: 'status',
      label: 'Status',
      width: 140,
      render: (v) => h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '3px' } }, STATUS_ICON[v.status] ? icon(STATUS_ICON[v.status]!, 16) : null, h('span', { class: 'txt', text: ITEM_STATUS_LABELS[v.status] })),
      sortValue: (v) => v.status,
    },
  };
  const columns = d.columns.map((c) => ({ ...colDefs[c.id]!, label: c.id === 'context' ? ctxLabel : c.label, width: c.id === 'preview' ? 200 : c.width }));
  const list = listView<ItemView>({
    ariaLabel: `${d.name} comments`,
    columns,
    rowKey: (v) => v.item.id,
    checkable: true,
    isChecked: (v) => store.selected(id).has(v.item.id),
    isCheckDisabled: (v) => v.status === 'excluded',
    onToggle: (v, checked) => {
      const s = store.selected(id);
      if (checked) s.add(v.item.id);
      else s.delete(v.item.id);
      renderCounts();
    },
    onActivate: (v) => showItemDetails(v.item, d, settings()),
    onContextMenu: (v, ev) =>
      showContextMenu(ev.clientX, ev.clientY, [
        { label: '&Properties…', onSelect: () => showItemDetails(v.item, d, settings()) },
        { label: '&Open on ' + d.name, onSelect: () => openPermalink(v.item.permalink), disabled: () => !v.item.permalink },
        'separator',
        ...(v.item.meta.subreddit ? [{ label: `Show only r/${v.item.meta.subreddit}`, onSelect: () => quickFilter('subreddits', v.item.meta.subreddit!) }] : []),
        ...(v.item.meta.videoTitle ? [{ label: 'Show only this video', onSelect: () => quickFilter('video', v.item.meta.videoUrl ?? v.item.meta.videoTitle!) }] : []),
        'separator',
        { label: 'E&xclude this comment', onSelect: () => void exclude('item', [v.item.id]), disabled: () => v.status === 'excluded' },
        ...(v.item.meta.subreddit ? [{ label: `Exclude r/${v.item.meta.subreddit}`, onSelect: () => void exclude('subreddit', [v.item.meta.subreddit!]) }] : []),
      ]),
    rowClass: (v) => (v.status === 'excluded' || v.status === 'completed' || v.status === 'deleted_elsewhere' ? 'muted' : null),
    emptyText: 'Nothing scanned yet. Click "Scan" to read your history.',
  });
  list.setSort('date', 'desc');

  function openPermalink(url: string | null): void {
    const a = safeLink(url, 'x');
    if (a instanceof HTMLAnchorElement) window.open(a.href, '_blank', 'noopener,noreferrer');
  }

  // ------------------------------------------------------------- root
  const main = h('div', { style: { display: 'flex', gap: '8px', flex: '1', minHeight: '260px' } }, filterPanel, h('div', { style: { flex: '1', display: 'flex', flexDirection: 'column', minWidth: '0' } }, list.root));
  // Target selector: which kind of content to scan, list and process.
  const targetRadios = multiTarget
    ? radioGroup<string>(
        `${id}-target`,
        [...d.targets.map((t) => ({ value: t.id, label: t.label })), { value: 'all', label: `Both (${d.targets.map((t) => t.label.replace(/ \(.*\)$/, '').toLowerCase()).join(' and ')})` }],
        store.target(id),
        (v) => {
          // Never keep hidden selections from another target: they would otherwise be processed too.
          const keep = new Set(targetTypes(v));
          const byId = new Map(views.map((x) => [x.item.id, x]));
          store.setSelection(id, new Set([...store.selected(id)].filter((sid) => { const x = byId.get(sid); return !!x && keep.has(x.item.contentType); })));
          store.setTarget(id, v);
        },
        { label: 'Target', inline: true },
      )
    : null;
  const targetRow = targetRadios ? h('div', { class: 'field-row' }, h('b', { text: 'Target:' }), targetRadios.root, h('span', { class: 'muted', text: 'Scanning, the list and operations apply to the selected target.' })) : null;
  const root = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', flex: '1', minHeight: '0' } }, header, summary, noticeLine, targetRow, tb, scanLine, opBox, main);

  function relabel(btn: HTMLButtonElement, label: string, iconId: string): void {
    setChildren(btn, icon(iconId, 16), h('span', {}, accelLabel(label).node));
  }

  // ----------------------------------------------------------- render
  function renderCounts(): void {
    const sel = store.selected(id);
    setText(sSel.v, sel.size.toLocaleString());
    list.refresh();
    const busy = !!store.progress && store.progress.platform === id;
    startBtn.disabled = sel.size === 0 || !store.platform(id)?.account || busy;
  }

  function renderOverview(): void {
    const p = store.platform(id);
    if (!p) return;
    const auth = p.auth;
    const acct = p.account;
    setChildren(
      accountText,
      auth?.state === 'signed_in' && acct
        ? h('span', {}, icon('check', 16), ` Signed in as ${acct.displayName}`)
        : acct
          ? h('span', {}, icon('warning', 16), ` Showing cached items for ${acct.displayName}. `, h('span', { class: 'muted', text: auth?.detail ?? 'Sign-in not checked in this session.' }))
          : h('span', { class: 'muted' }, auth?.detail ?? 'Sign-in not checked yet. Click "Check Sign-in" or "Scan".'),
    );
    setText(sDisc.v, p.counts.discovered.toLocaleString());
    setText(sProc.v, p.counts.processed.toLocaleString());
    setText(sOk.v, p.counts.successful.toLocaleString());
    setText(sFail.v, `${p.counts.failed.toLocaleString()}${p.counts.partial ? ` (${p.counts.partial} overwritten, not deleted)` : ''}`);
    const scanning = p.scan.state === 'running';
    scanLine.hidden = !(scanning || p.scan.state === 'failed' || p.scan.warning || p.scan.state === 'completed' || p.scan.state === 'canceled');
    scanBar.root.hidden = !scanning;
    setChildren(scanIcon, icon(scanning ? 'hourglass' : p.scan.state === 'failed' ? 'error' : p.scan.state === 'canceled' ? 'stop' : 'check', 16));
    setText(scanLabel, p.scan.state === 'failed' ? `Scan failed: ${p.scan.error ?? ''}` : (p.scan.label ?? ''));
    scanLabel.className = p.scan.state === 'failed' ? 'error-text' : '';
    scanBtn.disabled = scanning || !permissionOk;
    refreshBtn.disabled = scanning || !permissionOk;
    cancelScanBtn.hidden = !scanning;
    authBtn.disabled = scanning || !permissionOk;
    accessBtn.hidden = permissionOk;
    if (p.scan.warning) {
      noticeLine.hidden = false;
      setChildren(noticeLine, icon('info', 16), h('div', { text: p.scan.warning }));
    } else if (!permissionOk) {
      noticeLine.hidden = false;
      setChildren(noticeLine, icon('shield', 16), h('div', { text: `Firefox has not granted Social Scrubber 98 access to ${d.integration.hostPermissions.map((x) => x.replace(/^https:\/\/|\/\*$/g, '')).join(', ')}. Click "Grant Access…" to allow it. Nothing is sent anywhere else.` }));
    } else noticeLine.hidden = true;
    const progress = store.progress;
    const job = store.jobs.find((j) => j.platform === id && (j.state === 'running' || j.state === 'paused' || j.state === 'requires_attention' || j.state === 'pending'));
    pauseBtn.disabled = !(job && (job.state === 'running' || job.state === 'pending'));
    resumeBtn.disabled = !(job && (job.state === 'paused' || job.state === 'requires_attention'));
    stopBtn.disabled = !job;
    void progress;
    renderCounts();
  }

  function renderItems(): void {
    views = store.items.get(id)?.items ?? [];
    const f = { ...store.filter(id), contentTypes: store.target(id) === 'all' ? [] : targetTypes(store.target(id)) };
    shown = applyFilter(views, f);
    const inScope = views.filter(inTarget).length;
    list.setRows(shown);
    setText(matchCount, `${shown.length.toLocaleString()} of ${inScope.toLocaleString()} ${noun()} match.`);
    list.setEmptyText(inScope ? `No ${noun()} match the current filters.` : `No ${noun()} scanned yet. Click "Scan" to read them.`);
    relabel(scanBtn, `S&can ${multiTarget ? (store.target(id) === 'all' ? 'All' : d.targets.find((t) => t.id === store.target(id))!.label.replace(/ \(.*\)$/, '')) : d.targets[0]!.label}`, 'magnifier');
    renderOperation();
    renderCounts();
  }

  store.on('overview', renderOverview);
  store.on('jobs', renderOverview);
  store.on('progress', renderOverview);
  store.on('items', (p) => p === id && renderItems());
  store.on('filters', (p) => p === id && renderItems());
  store.on('selection', (p) => p === id && renderCounts());

  // ----------------------------------------------------------- actions
  async function checkPermission(): Promise<void> {
    permissionOk = await hasSitePermission(d.integration.hostPermissions);
    renderOverview();
  }
  void checkPermission();

  async function grantAccess(): Promise<void> {
    try {
      permissionOk = await requestSitePermission(d.integration.hostPermissions);
    } catch (e) {
      await alertBox('Site Access', 'error', errorMessage(e));
    }
    renderOverview();
  }

  async function checkAuth(): Promise<void> {
    authBtn.disabled = true;
    try {
      const a = await store.client.api.checkAuth(id);
      if (a.state !== 'signed_in') await alertBox(`${d.name} Sign-in`, 'warning', a.detail ?? `You do not appear to be signed in to ${d.name}.`);
    } catch (e) {
      await alertBox(`${d.name} Sign-in`, 'error', errorMessage(e));
    } finally {
      authBtn.disabled = false;
      await store.refreshOverview();
      await store.refreshItems(id);
    }
  }

  function scan(mode: 'full' | 'refresh'): void {
    if (!permissionOk) {
      void grantAccess();
      return;
    }
    store.client.api.startScan(id, mode, store.target(id)).catch((e) => alertBox(`Scan ${d.name}`, 'error', errorMessage(e)));
  }

  function selectAll(): void {
    store.setSelection(id, selection.selectMatching(store.selected(id), shown));
  }
  function deselectAll(): void {
    store.setSelection(id, new Set());
  }
  function deselectMatching(): void {
    store.setSelection(id, selection.deselectMatching(store.selected(id), shown));
  }
  function invert(): void {
    store.setSelection(id, selection.invert(store.selected(id), shown));
  }
  function resetFilters(): void {
    for (const el of fRefs.values()) {
      if (el instanceof HTMLSelectElement) el.selectedIndex = 0;
      else el.value = '';
    }
    olderDays.value = '';
    unknownBox.input.checked = false;
    store.setFilter(id, emptyFilter());
  }

  /** Selected ids that belong to the current target (hidden selections are never processed). */
  function selectedIds(): string[] {
    const byId = new Map(views.map((x) => [x.item.id, x]));
    return [...store.selected(id)].filter((sid) => {
      const v = byId.get(sid);
      return !!v && inTarget(v);
    });
  }

  function previewSelection(): void {
    const sel = store.selected(id);
    const items = views.filter((v) => sel.has(v.item.id));
    if (!items.length) {
      void alertBox('Preview', 'info', 'Nothing is selected.');
      return;
    }
    const body = h(
      'div',
      { class: 'panel-sunken native-scroll', style: { maxHeight: '50vh', overflow: 'auto' } },
      ...items.slice(0, 500).map((v) =>
        h(
          'div',
          { style: { padding: '4px 6px', borderBottom: '1px dotted var(--shadow)' } },
          h('div', { class: 'muted', text: `${v.item.contentType === 'post' ? 'Post' : v.item.contentType === 'reply' ? 'Reply' : 'Comment'} · ${formatDate(v.item.createdAt, settings().general.dateFormat) || v.item.createdAtLabel || 'date unavailable'} · ${v.item.meta.subreddit ? `r/${v.item.meta.subreddit}` : v.item.meta.videoTitle ?? v.item.meta.replyTo ?? ''}` }),
          v.item.meta.title ? h('div', { style: { fontWeight: 'bold' }, text: v.item.meta.title }) : null,
          h('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }, text: v.item.text ?? '(text not stored)' }),
        ),
      ),
      items.length > 500 ? h('div', { class: 'muted', style: { padding: '4px' }, text: `…and ${items.length - 500} more.` }) : null,
    );
    void messageBox({ title: `Preview: ${plural(items.length, 'selected item')}`, kind: 'info', message: body, buttons: [{ label: 'OK', value: 'ok', default: true }], cancelValue: 'ok', wide: true });
  }

  async function exclude(type: 'item' | 'subreddit', values: string[]): Promise<void> {
    try {
      await store.client.api.addExclusions(id, type, values);
    } catch (e) {
      await alertBox('Exclude', 'error', errorMessage(e));
    }
  }

  function excludeSelected(): void {
    const ids = selectedIds();
    if (!ids.length) {
      void alertBox('Exclude', 'info', 'Select the items you want to protect first.');
      return;
    }
    void confirmBox('Exclude Items', `Protect ${plural(ids.length, 'item')} from all operations? Excluded items cannot be selected until you remove the exclusion in the Backups tab.`, { kind: 'question' }).then((ok) => {
      if (ok) void exclude('item', ids);
    });
  }

  function exportBackup(): void {
    const ids = selectedIds();
    const fmt = settings().backups.defaultFormat;
    let format = fmt;
    let scope: 'selected' | 'all' = ids.length ? 'selected' : 'all';
    const fmtRadios = radioGroup<'json' | 'csv' | 'html'>(
      `${id}-fmt`,
      [
        { value: 'html', label: 'HTML archive (offline, searchable)' },
        { value: 'json', label: 'JSON (complete metadata)' },
        { value: 'csv', label: 'CSV (spreadsheets)' },
      ],
      fmt,
      (v) => (format = v),
      { label: 'Format' },
    );
    const scopeRadios = radioGroup<'selected' | 'all'>(
      `${id}-scope`,
      [
        { value: 'selected', label: `Selected items (${ids.length})`, disabled: !ids.length },
        { value: 'all', label: `Everything discovered on ${d.name} (${views.length})` },
      ],
      scope,
      (v) => (scope = v),
      { label: 'Comments' },
    );
    void messageBox({
      title: 'Export Backup',
      kind: 'info',
      message: h(
        'div',
        {},
        h('p', { text: 'Save a copy of your original posts and comments to a file on this computer. Nothing is uploaded.' }),
        fieldset('Items', scopeRadios.root),
        fieldset('Format', fmtRadios.root),
        h('p', { class: 'muted', style: { marginTop: '8px' }, text: 'A backup preserves your original text but cannot restore deleted comments to their original location.' }),
      ),
      buttons: [
        { label: 'Save…', value: 'save', default: true },
        { label: 'Cancel', value: 'cancel' },
      ],
      cancelValue: 'cancel',
    }).then(async (v) => {
      if (v !== 'save') return;
      try {
        const file = await store.client.api.exportItems(id, scope === 'selected' ? ids : null, format);
        saveFile(file);
      } catch (e) {
        await alertBox('Export Backup', 'error', errorMessage(e));
      }
    });
  }

  function activeJob() {
    return store.jobs.find((j) => j.platform === id && (j.state === 'running' || j.state === 'paused' || j.state === 'requires_attention' || j.state === 'pending'));
  }

  async function pauseActive(): Promise<void> {
    const j = activeJob();
    if (j) await store.client.api.pauseJob(j.id).catch((e) => alertBox('Pause', 'error', errorMessage(e)));
  }
  async function resumeActive(): Promise<void> {
    const j = activeJob();
    if (!j) return;
    await resumeWithConfirmation(store, j).catch((e) => alertBox('Resume', 'error', errorMessage(e)));
  }
  async function stopActive(): Promise<void> {
    const j = activeJob();
    if (!j) return;
    if (await confirmBox('Stop Operation', 'Stop this operation? Remaining comments will be canceled.', { ok: 'Stop', cancel: 'Keep Running' })) {
      await store.client.api.cancelJob(j.id).catch((e) => alertBox('Stop', 'error', errorMessage(e)));
    }
  }

  async function start(): Promise<void> {
    const ids = selectedIds();
    if (!ids.length) return;
    if ((operation === 'scramble' || operation === 'scramble_delete') && replacement.mode === 'custom' && !replacement.customText?.trim()) {
      await alertBox('Replacement Text', 'warning', 'Enter the custom replacement text, or choose Random words.');
      return;
    }
    startBtn.disabled = true;
    try {
      // Re-check the live account first so the dialog shows who will be affected.
      const auth = await store.client.api.checkAuth(id);
      if (auth.state !== 'signed_in' || !auth.account) {
        await alertBox(d.name, 'warning', auth.detail ?? `Sign in to ${d.name} first.`);
        return;
      }
      const listingAccount = store.items.get(id)?.account;
      if (listingAccount && listingAccount.id !== auth.account.id) {
        await alertBox(d.name, 'warning', `You are signed in as ${auth.account.displayName}, but the comment list belongs to ${listingAccount.displayName}. Scan again with the correct account.`);
        await store.refreshItems(id);
        return;
      }
      const preview = await store.client.api.previewJob(id, operation, ids);
      const scr = operation !== 'delete';
      const replLabel = scr ? `${replacement.mode === 'custom' ? `"${(replacement.customText ?? '').slice(0, 40)}"` : 'Random words'} + "${SCRAMBLE_SIGNATURE}"` : null;
      const res = await confirmOperation(preview, d, settings(), { replacementLabel: replLabel });
      if (res.exportFirst) {
        exportBackup();
        return;
      }
      if (!res.confirmed) return;
      const created = await store.client.api.createJob({
        platform: id,
        operation,
        itemIds: ids,
        expectedAccountId: preview.account.id,
        replacement: scr ? replacement : null,
        options: { deleteIfEditRefused: operation === 'scramble_delete' && deleteIfEditRefused },
        confirmation: { acknowledged: true, typed: res.typed },
      });
      store.setSelection(id, new Set());
      await store.refreshJobs();
      progressWin.show(created.job.id);
    } catch (e) {
      await alertBox(`${OPERATION_LABELS[operation]}`, 'error', errorMessage(e));
    } finally {
      renderCounts();
    }
  }

  renderOperation();
  renderItems();
  renderOverview();

  return {
    root,
    scan,
    selectAll,
    deselectAll,
    invert,
    resetFilters,
    exportBackup,
    excludeSelected,
    checkAuth: () => void checkAuth(),
  };
}
