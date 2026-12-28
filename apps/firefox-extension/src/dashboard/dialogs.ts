import type { JobPreview, Overview } from '@ss98/core';
import {
  type AppSettings,
  type ContentItem,
  type JobRecord,
  type OperationKind,
  type PlatformDescriptor,
  OPERATION_LABELS,
  JOB_STATE_LABELS,
  describeItemCounts,
} from '@ss98/shared-types';
import { type Child, alertBox, button, checkbox, h, icon, messageBox, openDialog, progressBar, retroWindow, setChildren, setText } from '@ss98/ui-retro';
import type { Store } from './store.ts';
import { countdown, formatDate, formatDuration, plural } from '../shared/format.ts';
import { errorMessage } from '../shared/client.ts';

const LINK_HOSTS = ['reddit.com', 'redd.it', 'youtube.com', 'youtu.be', 'x.com', 'twitter.com'];

/** An external link from a link post: any http(s) site, opened without referrer. */
function externalLink(url: string | null | undefined): Child {
  if (!url) return h('span', { class: 'muted', text: 'none' });
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return h('span', { class: 'muted', text: 'unavailable' });
    return h('a', { href: u.toString(), target: '_blank', rel: 'noopener noreferrer', text: u.toString() });
  } catch {
    return h('span', { class: 'muted', text: 'unavailable' });
  }
}

export function safeLink(url: string | null | undefined, label: string): Child {
  if (!url) return h('span', { class: 'muted', text: 'unavailable' });
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !LINK_HOSTS.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`))) return h('span', { class: 'muted', text: 'unavailable' });
    return h('a', { href: u.toString(), target: '_blank', rel: 'noopener noreferrer', text: label });
  } catch {
    return h('span', { class: 'muted', text: 'unavailable' });
  }
}

function facts(rows: [string, Child][]): HTMLDListElement {
  const dl = h('dl', { class: 'facts' });
  for (const [k, v] of rows) dl.append(h('dt', { text: k }), h('dd', {}, v));
  return dl;
}

const unavailable = () => h('span', { class: 'muted', text: 'unavailable' });

// ------------------------------------------------------------ confirmation

export interface ConfirmResult {
  confirmed: boolean;
  typed: string;
  exportFirst: boolean;
}

export async function confirmOperation(p: JobPreview, d: PlatformDescriptor, settings: AppSettings, opts: { replacementLabel: string | null }): Promise<ConfirmResult> {
  const verb = OPERATION_LABELS[p.operation];
  const what = p.byType.posts && p.byType.comments ? 'posts and comments' : p.byType.posts ? 'posts' : 'comments';
  const backupLine: Child =
    p.backup.covered >= p.eligible && p.eligible > 0
      ? h('span', { class: 'success-text', text: `All selected ${what} are covered by a backup (latest ${formatDate(p.backup.latest?.createdAt, settings.general.dateFormat)}).` })
      : h(
          'span',
          {},
          p.backup.covered ? `${plural(p.backup.covered, 'item')} of ${p.backup.total} covered by an exported backup. ` : `No exported backup covers these ${what}. `,
          p.backup.autoSnapshot ? 'An internal snapshot will be saved automatically before processing.' : h('b', { class: 'error-text', text: 'No automatic snapshot (disabled in Settings).' }),
        );
  let ack = false;
  let typed = '';
  const typeInput = p.typedConfirmation ? h('input', { type: 'text', aria: { label: `Type ${p.typedConfirmation} to confirm` }, attrs: { autocomplete: 'off', spellcheck: 'false' } }) : null;
  let start: HTMLButtonElement | undefined;
  const update = () => {
    const okTyped = !p.typedConfirmation || typed.trim().toUpperCase() === p.typedConfirmation;
    if (start) start.disabled = !(ack && okTyped && p.eligible > 0);
  };
  const ackBox = checkbox(p.operation === 'scramble' ? 'I understand the original text will be replaced on the platform.' : 'I understand this cannot be undone.', false, (v) => {
    ack = v;
    update();
  });
  typeInput?.addEventListener('input', () => {
    typed = typeInput.value;
    update();
  });
  const skipped: string[] = [];
  if (p.excluded) skipped.push(`${p.excluded} excluded`);
  if (p.alreadyQueued) skipped.push(`${p.alreadyQueued} already queued`);
  if (p.alreadyDeleted) skipped.push(`${p.alreadyDeleted} already deleted`);
  const sample = h(
    'div',
    { class: 'panel-sunken native-scroll', style: { maxHeight: '120px', overflow: 'auto', fontSize: '11px' } },
    ...p.sample.slice(0, 50).map((s) => h('div', { style: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', padding: '1px 3px' } }, `${s.date ? formatDate(s.date, settings.general.dateFormat, false) : '----'}  ${s.context ?? ''}  ${s.preview ?? '(text not stored)'}`)),
    p.eligible > p.sample.length ? h('div', { class: 'muted', style: { padding: '1px 3px' }, text: `…and ${p.eligible - p.sample.length} more` }) : null,
  );
  const body = h(
    'div',
    { class: 'message' },
    icon('warning', 32),
    h(
      'div',
      { class: 'message-text' },
      h('p', {}, h('b', { text: `You are about to ${verb.toLowerCase()} ${describeItemCounts(p.byType)} on ${d.name}.` })),
      facts([
        ['Platform:', d.name],
        ['Account:', h('span', {}, p.account.displayName, h('span', { class: 'muted', text: ' (re-verified before starting)' }))],
        ['Operation:', opts.replacementLabel ? `${verb} — replacement: ${opts.replacementLabel}` : verb],
        ['Affected:', `${describeItemCounts(p.byType)}${skipped.length ? ` (${skipped.join(', ')} — will be skipped)` : ''}`],
        ['Backup:', backupLine],
      ]),
      settings.backups.remindBeforeDestructive && p.backup.covered < p.eligible
        ? h('div', { class: 'callout', style: { marginBottom: '6px' } }, icon('floppy', 16), h('div', {}, h('b', { text: 'Reminder: ' }), `export a backup of these ${what} first so you keep your own copy. Use "Export Backup First…" below.`))
        : null,
      h('div', { class: 'callout' }, icon('info', 16), h('div', {}, h('b', { text: 'This is irreversible. ' }), p.irreversibleText)),
      h('p', { class: 'muted', style: { margin: '8px 0' }, text: p.disclaimer }),
      h('details', {}, h('summary', { text: `Preview affected ${what} (${Math.min(50, p.eligible)} shown)` }), sample),
      h('div', { style: { marginTop: '8px' } }, ackBox.root),
      typeInput ? h('div', { class: 'field-row', style: { marginTop: '6px' } }, h('label', { text: `Type ${p.typedConfirmation} to confirm:` }), typeInput) : null,
    ),
  );
  const { result, ctx } = openDialog<'start' | 'export' | 'cancel'>({
    title: `Confirm ${verb}`,
    iconId: 'app16',
    body,
    wide: true,
    cancelValue: 'cancel',
    buttons: [
      { label: 'Export Backup First…', value: 'export' },
      { label: `Start ${verb}`, value: 'start', default: true, disabled: true },
      { label: 'Cancel', value: 'cancel' },
    ],
    initialFocus: () => ackBox.input,
  });
  start = ctx.button('start');
  update();
  const v = await result;
  return { confirmed: v === 'start', typed, exportFirst: v === 'export' };
}

// --------------------------------------------------------------- progress

/**
 * Classic file-operation progress window, bound to the live engine state.
 * Non-modal: it can be hidden and reopened from the Task Queue or popup.
 */
export class ProgressWindow {
  private layer: HTMLDivElement | null = null;
  private els!: {
    title: (t: string) => void;
    op: HTMLElement;
    stage: HTMLElement;
    item: HTMLElement;
    bar: ReturnType<typeof progressBar>;
    processed: HTMLElement;
    remaining: HTMLElement;
    ok: HTMLElement;
    failed: HTMLElement;
    eta: HTMLElement;
    pause: HTMLButtonElement;
    stop: HTMLButtonElement;
    note: HTMLElement;
  };
  private jobId: string | null = null;
  private dismissedFor: string | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly store: Store) {
    store.on('progress', () => this.render());
    store.on('jobs', () => this.render());
  }

  show(jobId?: string): void {
    if (jobId) this.jobId = jobId;
    this.dismissedFor = null;
    if (!this.layer) this.build();
    this.render();
  }

  hide(): void {
    this.dismissedFor = this.jobId;
    this.layer?.remove();
    this.layer = null;
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
  }

  /** Called on progress events: open automatically for a newly started job. */
  autoOpen(): void {
    const p = this.store.progress;
    if (p && p.jobId !== this.dismissedFor && !this.layer) this.show(p.jobId);
  }

  private build(): void {
    const op = h('div', {});
    const stage = h('div', {});
    const item = h('div', { class: 'muted', style: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } });
    const bar = progressBar('Operation progress');
    const cell = () => h('span', { style: { fontWeight: 'bold' } });
    const processed = cell();
    const remaining = cell();
    const ok = cell();
    const failed = cell();
    const eta = h('div', {});
    const note = h('div', { class: 'callout', hidden: true });
    const pause = button({ label: '&Pause', onClick: () => void this.togglePause() });
    const stop = button({ label: '&Stop', onClick: () => void this.stop() });
    const hide = button({ label: '&Hide', onClick: () => this.hide() });
    const grid = h(
      'div',
      { style: { display: 'grid', gridTemplateColumns: 'auto 1fr auto 1fr', gap: '2px 8px', margin: '6px 0' } },
      'Processed:', processed, 'Remaining:', remaining, 'Successful:', ok, 'Failed:', failed,
    );
    const win = retroWindow(
      { title: 'Social Scrubber 98', iconId: 'app16', close: () => this.hide(), class: 'dialog' },
      h('div', { class: 'message' }, h('div', { class: 'hourglass-wrap' }, icon('recycle', 32)), h('div', { class: 'message-text' }, op, stage, item)),
      bar.root,
      grid,
      eta,
      note,
      h('div', { class: 'dialog-buttons' }, pause, stop, hide),
    );
    win.root.setAttribute('role', 'dialog');
    win.root.removeAttribute('aria-labelledby');
    win.root.setAttribute('aria-label', 'Operation progress');
    win.root.style.maxWidth = '420px';
    this.layer = h('div', { class: 'dialog-layer', style: { pointerEvents: 'none', placeItems: 'end end' } }, win.root);
    win.root.style.pointerEvents = 'auto';
    document.body.appendChild(this.layer);
    this.els = { title: (t) => win.setTitle(t), op, stage, item, bar, processed, remaining, ok, failed, eta, pause, stop, note };
    this.tick = setInterval(() => this.render(), 1000);
  }

  private job(): JobRecord | undefined {
    return this.store.jobs.find((j) => j.id === this.jobId);
  }

  private render(): void {
    if (!this.layer) return;
    const p = this.store.progress && (!this.jobId || this.store.progress.jobId === this.jobId) ? this.store.progress : null;
    const job = this.job();
    if (!p && !job) return;
    const name = this.store.platform(p?.platform ?? job!.platform)?.descriptor.name ?? '';
    const operation = (p?.operation ?? job!.operation) as OperationKind;
    const totals = p?.totals ?? job!.totals;
    const finished = totals.completed + totals.failed + totals.skipped + totals.canceled;
    const verb = OPERATION_LABELS[operation];
    this.els.title(`${verb}${p ? ` — ${p.percent}%` : ''}`);
    setText(this.els.op, `${verb} on ${name}${job ? ` as ${job.account.displayName}` : ''}`);
    const state = job?.state ?? 'running';
    if (p) {
      setText(this.els.stage, p.wait ? `${p.wait.message} Resumes in ${countdown(p.wait.until)}.` : `Stage: ${p.stageLabel}`);
      setText(this.els.item, p.currentNativeId ? `Comment ${p.currentNativeId}${p.currentPreview ? ` — "${p.currentPreview}"` : ''}` : p.pendingVerification ? `${p.pendingVerification} deletion(s) awaiting verification` : '');
    } else {
      setText(this.els.stage, `Status: ${JOB_STATE_LABELS[state]}`);
      setText(this.els.item, job?.finishedAt ? `Finished ${new Date(job.finishedAt).toLocaleTimeString()}` : '');
    }
    const pct = totals.total ? Math.floor((finished / totals.total) * 100) : 0;
    this.els.bar.set(pct, `${pct}%`);
    setText(this.els.processed, `${finished.toLocaleString()} of ${totals.total.toLocaleString()} (${pct}%)`);
    setText(this.els.remaining, (totals.total - finished).toLocaleString());
    setText(this.els.ok, totals.completed.toLocaleString());
    setText(this.els.failed, `${totals.failed.toLocaleString()}${totals.partial ? ` (${totals.partial} overwritten, not deleted)` : ''}`);
    setText(this.els.eta, p ? (p.wait ? 'Time remaining: waiting for the platform.' : `Time remaining: ${p.etaMs === null ? 'Calculating…' : `About ${formatDuration(p.etaMs)}`}`) : state === 'completed' ? 'Done.' : '');
    const paused = state === 'paused' || state === 'requires_attention';
    setChildren(this.els.pause, h('span', {}, paused ? 'Resume' : 'Pause'));
    this.els.pause.disabled = !(state === 'running' || paused);
    this.els.stop.disabled = !(state === 'running' || paused || state === 'pending');
    this.els.note.hidden = !(paused && job?.pause);
    if (paused && job?.pause) setChildren(this.els.note, icon(state === 'requires_attention' ? 'warning' : 'info', 16), h('div', { text: job.pause.message }));
  }

  private async togglePause(): Promise<void> {
    const job = this.job() ?? this.store.jobs.find((j) => j.id === this.store.progress?.jobId);
    if (!job) return;
    try {
      if (job.state === 'paused' || job.state === 'requires_attention') await resumeWithConfirmation(this.store, job);
      else await this.store.client.api.pauseJob(job.id);
    } catch (e) {
      await alertBox('Social Scrubber 98', 'error', errorMessage(e));
    }
  }

  private async stop(): Promise<void> {
    const job = this.job();
    if (!job) return;
    const ok = await messageBox({
      title: 'Stop Operation',
      kind: 'question',
      message: h('div', {}, h('p', { text: 'Stop this operation? Items already processed stay processed; the rest are canceled.' }), h('p', { class: 'muted', text: 'An edit or deletion that was already sent is checked before the job closes.' })),
      buttons: [
        { label: 'Stop', value: 'stop', default: true },
        { label: 'Keep Running', value: 'keep' },
      ],
      cancelValue: 'keep',
    });
    if (ok !== 'stop') return;
    try {
      await this.store.client.api.cancelJob(job.id);
    } catch (e) {
      await alertBox('Social Scrubber 98', 'error', errorMessage(e));
    }
  }
}

/** Resuming always re-verifies the account; interrupted or account-related pauses need explicit confirmation. */
export async function resumeWithConfirmation(store: Store, job: JobRecord): Promise<void> {
  const needs = job.requiresConfirmation || job.state === 'requires_attention' || (job.pause && job.pause.reason !== 'user');
  if (needs) {
    const verb = OPERATION_LABELS[job.operation];
    const remaining = job.totals.pending + job.totals.inProgress + job.totals.attention;
    const res = await messageBox({
      title: `Resume ${verb}`,
      kind: 'warning',
      wide: true,
      message: h(
        'div',
        {},
        h('p', {}, h('b', { text: job.requiresConfirmation ? 'This destructive job was interrupted.' : 'This job was paused by Social Scrubber 98.' })),
        job.pause ? h('p', { text: job.pause.message }) : null,
        facts([
          ['Platform:', store.platform(job.platform)?.descriptor.name ?? job.platform],
          ['Account:', `${job.account.displayName} (must still be signed in)`],
          ['Operation:', verb],
          ['Remaining:', plural(remaining, 'item')],
        ]),
        h('p', { text: 'Resume destructive processing now?' }),
      ),
      buttons: [
        { label: 'Resume', value: 'resume', default: true },
        { label: 'Cancel', value: 'cancel' },
      ],
      cancelValue: 'cancel',
    });
    if (res !== 'resume') return;
  }
  await store.client.api.resumeJob(job.id, true);
}

// ------------------------------------------------------------- item detail

export function showItemDetails(item: ContentItem, d: PlatformDescriptor, settings: AppSettings): void {
  const m = item.meta;
  const rows: [string, Child][] = [
    ['ID:', item.nativeId],
    ['Date:', item.createdAt ? formatDate(item.createdAt, settings.general.dateFormat) : item.createdAtLabel ?? unavailable()],
    ['Type:', item.contentType === 'post' ? 'Post' : item.contentType === 'reply' || m.isReply ? 'Reply' : m.isReply === false || item.contentType === 'comment' ? 'Comment' : unavailable()],
  ];
  if (item.contentType === 'post') {
    rows.push(['Title:', m.title ?? unavailable()]);
    if (m.linkUrl !== undefined) rows.push(['Links to:', externalLink(m.linkUrl)]);
  }
  if (m.replyTo) rows.push(['In reply to:', m.replyTo]);
  if (d.id === 'reddit' || m.subreddit !== undefined) {
    rows.push(['Subreddit:', m.subreddit ? `r/${m.subreddit}` : unavailable()]);
    if (item.contentType !== 'post') rows.push(['Thread:', m.threadTitle ?? unavailable()]);
    rows.push(['Score:', typeof m.score === 'number' ? String(m.score) : unavailable()]);
  }
  if (d.id === 'x' && typeof m.score === 'number') rows.push(['Likes:', String(m.score)]);
  if (d.id === 'youtube' || m.videoTitle !== undefined) {
    rows.push(['Video:', m.videoTitle ? safeLink(m.videoUrl, m.videoTitle) : unavailable()]);
    rows.push(['Channel:', m.channel ?? unavailable()]);
  }
  rows.push(['Permalink:', safeLink(item.permalink, 'Open on the platform')]);
  rows.push(['Last seen:', formatDate(item.lastSeenAt, settings.general.dateFormat)]);
  const text = item.text === null ? h('p', { class: 'muted', text: 'The original text is not stored (Settings > Backups).' }) : h('div', { class: 'panel-sunken console native-scroll', style: { maxHeight: '240px', overflow: 'auto', padding: '6px', fontFamily: 'inherit', fontSize: '12px' }, text: item.text });
  void openDialog({ title: `${item.contentType === 'post' ? 'Post' : item.contentType === 'reply' ? 'Reply' : 'Comment'} Properties`, iconId: 'document', body: h('div', {}, facts(rows), text), buttons: [{ label: 'OK', value: 'ok', default: true }], cancelValue: 'ok', wide: true }).result;
}

// ------------------------------------------------------------- help / about

export function aboutDialog(o: Overview): void {
  const rows = o.platforms.map((p) => {
    const c = p.descriptor.capabilities;
    return h('tr', {}, h('td', { text: p.descriptor.name }), h('td', { text: c.scan }), h('td', { text: c.delete }), h('td', { text: c.edit }), h('td', { text: c.verify }));
  });
  const table = h('table', { style: { borderCollapse: 'collapse', width: '100%' } }, h('thead', {}, h('tr', {}, ...['Platform', 'Scan', 'Delete', 'Edit', 'Verify'].map((t) => h('th', { text: t, style: { textAlign: 'left', paddingRight: '8px' } })))), h('tbody', {}, ...rows));
  void openDialog({
    title: 'About Social Scrubber 98',
    body: h(
      'div',
      { class: 'message' },
      icon('app', 64),
      h(
        'div',
        { class: 'message-text' },
        h('p', {}, h('b', { text: 'Social Scrubber 98' }), ` Version ${o.appVersion}`),
        h('p', { text: 'Digital footprint maintenance utility. Runs entirely in your browser: no accounts, no servers, no telemetry.' }),
        h('p', { text: 'Free and open source (MIT licence). All features are included.' }),
        h('div', { class: 'separator-h' }),
        h('p', {}, h('b', { text: 'Platform capabilities' })),
        h('div', { class: 'panel-sunken', style: { padding: '4px' } }, table),
        h('p', { class: 'muted', style: { marginTop: '8px' }, text: 'YouTube, Reddit, X and Bluesky are trademarks of their respective owners. Social Scrubber 98 is not affiliated with or endorsed by them.' }),
      ),
    ),
    buttons: [{ label: 'OK', value: 'ok', default: true }],
    cancelValue: 'ok',
    wide: true,
  }).result;
}

export function limitationsDialog(o: Overview): void {
  const sections = o.platforms.map((p) =>
    h(
      'fieldset',
      {},
      h('legend', { text: p.descriptor.name }),
      h('p', {}, h('b', { text: 'How it works: ' }), p.descriptor.integration.summary),
      h('p', {}, h('b', { text: 'Verification: ' }), p.descriptor.integration.verification),
      h('ul', { style: { margin: '4px 0', paddingLeft: '18px' } }, ...p.descriptor.limitations.map((l) => h('li', { text: l }))),
      h('p', { class: 'muted' }, h('b', { text: 'Platform rules: ' }), p.descriptor.compliance.notes),
    ),
  );
  void openDialog({ title: 'Known Limitations', iconId: 'info', body: h('div', { class: 'native-scroll', style: { maxHeight: '60vh', overflow: 'auto', paddingRight: '4px' } }, ...sections), buttons: [{ label: 'OK', value: 'ok', default: true }], cancelValue: 'ok', wide: true }).result;
}

export function privacyDialog(): void {
  void alertBox(
    'Privacy Information',
    'info',
    h(
      'div',
      {},
      h('p', { text: 'Social Scrubber 98 works only inside your browser:' }),
      h(
        'ul',
        { style: { margin: '0 0 8px', paddingLeft: '18px' } },
        h('li', { text: 'No account, no server, no telemetry, no analytics, no ads.' }),
        h('li', { text: 'Your scanned posts and comments, logs and backups are stored locally in this browser profile only.' }),
        h('li', { text: 'Your cookies, passwords and session tokens are never read, stored or sent anywhere by the extension.' }),
        h('li', { text: 'Backups are files you save yourself; they are never uploaded.' }),
        h('li', { text: 'For Bluesky, your public posts are listed and deletions are checked through Bluesky\'s public API (public.api.bsky.app, plc.directory and your account\'s server). These requests are read-only and carry no cookies or passwords.' }),
        h('li', { text: 'You can delete all stored data at any time in Settings > Privacy.' }),
      ),
      h('p', { class: 'muted', text: 'Deleting or overwriting posts and comments does not necessarily remove them from third-party archives, backups, screenshots or moderation records.' }),
    ),
  );
}

export function helpDialog(): void {
  const step = (n: string, t: string) => h('li', {}, h('b', { text: n }), ` ${t}`);
  void openDialog({
    title: 'Help Topics',
    iconId: 'question',
    wide: true,
    body: h(
      'div',
      { class: 'native-scroll', style: { maxHeight: '60vh', overflow: 'auto' } },
      h('p', {}, h('b', { text: 'Getting started' })),
      h(
        'ol',
        { style: { paddingLeft: '18px', margin: '0 0 8px' } },
        step('Sign in', 'to YouTube (Google), Reddit, X or Bluesky in this browser as usual.'),
        step('Grant Access', 'on the platform tab if Firefox asks for site permission.'),
        step('Choose a Target and Scan', '(posts, comments or both, where the platform has both) to build a local list. The tab or window it opens must stay open, and for YouTube, X and Bluesky it must stay visible.'),
        step('Filter and select', 'the items you want to process. Excluded items and subreddits are never touched.'),
        step('Export Backup', 'to keep a copy (JSON, CSV or an offline HTML archive).'),
        step('Start Operation', ', review the confirmation, and watch progress. You can Pause, Resume or Stop at any time.'),
      ),
      h('p', {}, h('b', { text: 'Safety' })),
      h('p', { text: 'Before every item the signed-in account is re-checked. If it changes, processing pauses. After a browser restart, interrupted jobs wait for you to confirm before continuing. Every overwrite and deletion is verified independently.' }),
      h('p', {}, h('b', { text: 'Keyboard' })),
      h('p', { text: 'Alt+letter opens menus, F10 focuses the menu bar, arrow keys move in lists, Space toggles the focused row, Enter opens its properties, F5 refreshes.' }),
    ),
    buttons: [{ label: 'OK', value: 'ok', default: true }],
    cancelValue: 'ok',
  }).result;
}

export function welcomeDialog(): Promise<unknown> {
  return openDialog({
    title: 'Welcome to Social Scrubber 98',
    body: h(
      'div',
      { class: 'message' },
      icon('app', 32),
      h(
        'div',
        { class: 'message-text' },
        h('p', {}, h('b', { text: 'Thanks for installing Social Scrubber 98.' })),
        h('p', { text: 'This utility helps you back up and delete your own YouTube comments, Reddit posts and comments (with an optional overwrite first), X posts and replies, and Bluesky posts and replies. It works locally with the accounts you are already signed in to in this browser.' }),
        h('p', { text: 'Always export a backup before deleting, and try a few items first. Deletions cannot be undone, and copies may still exist in third-party archives.' }),
        h('p', { class: 'muted', text: 'Choose a platform tab to begin.' }),
      ),
    ),
    buttons: [{ label: 'OK', value: 'ok', default: true }],
    cancelValue: 'ok',
  }).result;
}

export function attentionDialog(store: Store, job: JobRecord, openQueue: () => void): void {
  const name = store.platform(job.platform)?.descriptor.name ?? job.platform;
  void messageBox({
    title: 'Social Scrubber 98',
    kind: job.state === 'requires_attention' ? 'warning' : 'info',
    message: h('div', {}, h('p', {}, h('b', { text: `${OPERATION_LABELS[job.operation]} on ${name} is ${job.state === 'requires_attention' ? 'paused and needs your attention' : 'paused'}.` })), h('p', { text: job.pause?.message ?? '' })),
    buttons: [
      { label: 'Open Task Queue', value: 'queue', default: true },
      { label: 'OK', value: 'ok' },
    ],
    cancelValue: 'ok',
  }).then((v) => {
    if (v === 'queue') openQueue();
  });
}
