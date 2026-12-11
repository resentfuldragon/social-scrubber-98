import { type JobRecord, type TaskRecord, JOB_STATE_LABELS, OPERATION_LABELS, STAGE_LABELS, TASK_STATE_LABELS } from '@ss98/shared-types';
import { alertBox, button, confirmBox, h, icon, listView, messageBox, separator, setChildren, toolbar } from '@ss98/ui-retro';
import type { Store } from './store.ts';
import { type ProgressWindow, resumeWithConfirmation } from './dialogs.ts';
import { errorMessage } from '../shared/client.ts';
import { formatDate, plural } from '../shared/format.ts';

const STATE_ICON: Record<string, string> = { running: 'play', paused: 'pause', requires_attention: 'warning', completed: 'check', canceled: 'stop', pending: 'hourglass' };

export function queueTab(store: Store, progressWin: ProgressWindow): HTMLElement {
  let selectedJob: JobRecord | null = null;
  let tasks: TaskRecord[] = [];
  const fmt = () => store.overview?.settings.general.dateFormat ?? 'iso';
  const pname = (p: string) => store.platform(p)?.descriptor.name ?? p;

  const pauseB = button({ label: '&Pause', iconId: 'pause', variant: 'compact', onClick: () => void act('pause') });
  const resumeB = button({ label: 'Res&ume…', iconId: 'play', variant: 'compact', onClick: () => void act('resume') });
  const stopB = button({ label: 'S&top', iconId: 'stop', variant: 'compact', onClick: () => void act('stop') });
  const retryB = button({ label: 'Retry &Failed…', iconId: 'refresh', variant: 'compact', onClick: () => void act('retry') });
  const removeB = button({ label: 'Re&move', iconId: 'trash', variant: 'compact', onClick: () => void act('remove') });
  const showB = button({ label: 'Show Pro&gress', iconId: 'recycle', variant: 'compact', onClick: () => selectedJob && progressWin.show(selectedJob.id) });

  const jobs = listView<JobRecord>({
    ariaLabel: 'Jobs',
    columns: [
      { id: 'state', label: 'State', width: 140, render: (j) => h('span', { style: { display: 'inline-flex', gap: '3px', alignItems: 'center' } }, icon(STATE_ICON[j.state] ?? 'document', 16), h('span', { class: 'txt', text: JOB_STATE_LABELS[j.state] })), sortValue: (j) => j.state },
      { id: 'op', label: 'Operation', width: 130, render: (j) => OPERATION_LABELS[j.operation], sortValue: (j) => j.operation },
      { id: 'platform', label: 'Platform', width: 80, render: (j) => pname(j.platform), sortValue: (j) => j.platform },
      { id: 'account', label: 'Account', width: 120, flex: true, render: (j) => j.account.displayName },
      {
        id: 'progress',
        label: 'Progress',
        width: 110,
        render: (j) => `${j.totals.completed + j.totals.failed + j.totals.skipped + j.totals.canceled} / ${j.totals.total}`,
        sortValue: (j) => j.totals.total,
      },
      { id: 'failed', label: 'Failed', width: 60, align: 'right', render: (j) => String(j.totals.failed), sortValue: (j) => j.totals.failed },
      { id: 'created', label: 'Created', width: 130, render: (j) => formatDate(j.createdAt, fmt()), sortValue: (j) => j.createdAt },
    ],
    rowKey: (j) => j.id,
    onFocusChange: (j) => void selectJob(j),
    rowClass: (j) => (selectedJob?.id === j.id ? 'selected' : null),
    emptyText: 'No jobs yet. Start an operation from the YouTube or Reddit tab.',
  });
  jobs.setSort('created', 'desc');

  const taskList = listView<TaskRecord>({
    ariaLabel: 'Items in the selected job',
    columns: [
      { id: 'n', label: '#', width: 46, align: 'right', render: (t) => String(t.order + 1), sortValue: (t) => t.order },
      { id: 'id', label: 'ID', width: 130, render: (t) => t.nativeId, sortValue: (t) => t.nativeId },
      { id: 'type', label: 'Type', width: 60, render: (t) => (t.contentType === 'post' ? 'Post' : t.contentType === 'reply' ? 'Reply' : 'Comment'), sortValue: (t) => t.contentType ?? 'comment' },
      { id: 'preview', label: 'Text', width: 160, flex: true, render: (t) => t.preview ?? '(text not stored)' },
      {
        id: 'state',
        label: 'State',
        width: 150,
        render: (t) => `${TASK_STATE_LABELS[t.state]}${t.partial ? ' (overwritten, not deleted)' : ''}`,
        sortValue: (t) => t.state,
      },
      {
        id: 'stage',
        label: 'Stages',
        width: 160,
        render: (t) =>
          h(
            'span',
            { style: { display: 'inline-flex', gap: '2px' } },
            ...t.stages.map((s) =>
              h('span', { title: `${STAGE_LABELS[s.kind]}: ${s.state}${s.detail ? ` — ${s.detail}` : ''}`, class: 'badge', style: { background: s.state === 'completed' ? '#008000' : s.state === 'failed' ? '#c00000' : s.state === 'skipped' ? '#808080' : 'transparent', color: s.state === 'pending' || s.state === 'in_progress' ? 'inherit' : '#fff' }, text: s.kind === 'edit' ? 'E' : s.kind === 'verify_edit' ? 'V' : s.kind === 'delete' ? 'D' : 'V' }),
            ),
          ),
      },
      { id: 'error', label: 'Message', width: 200, render: (t) => t.lastError?.message ?? t.skipReason ?? [...t.stages].reverse().find((s) => s.detail)?.detail ?? '' },
    ],
    rowKey: (t) => t.id,
    onActivate: (t) =>
      void messageBox({
        title: `${t.contentType === 'post' ? 'Post' : t.contentType === 'reply' ? 'Reply' : 'Comment'} ${t.nativeId}`,
        kind: t.state === 'failed' ? 'error' : 'info',
        wide: true,
        message: h(
          'div',
          {},
          h('p', { text: `State: ${TASK_STATE_LABELS[t.state]}${t.partial ? ' — overwritten but NOT deleted' : ''}` }),
          ...t.stages.map((s) => h('p', { text: `${STAGE_LABELS[s.kind]}: ${s.state}${s.attempts ? ` (${s.attempts} attempt${s.attempts > 1 ? 's' : ''})` : ''}${s.error ? ` — ${s.error}` : ''}${s.detail ? ` — ${s.detail}` : ''}` })),
          t.lastError ? h('p', { class: 'error-text', text: `${t.lastError.code}: ${t.lastError.message}` }) : null,
        ),
        buttons: [{ label: 'OK', value: 'ok', default: true }],
        cancelValue: 'ok',
      }),
    emptyText: 'Select a job above to see its items.',
  });

  const details = h('div', { class: 'panel-etched', style: { minHeight: '36px' } });

  async function selectJob(j: JobRecord | null): Promise<void> {
    selectedJob = j;
    jobs.refresh();
    renderButtons();
    renderDetails();
    tasks = j ? await store.client.api.listTasks(j.id) : [];
    taskList.setRows(tasks);
  }

  function renderDetails(): void {
    const j = selectedJob ? store.jobs.find((x) => x.id === selectedJob!.id) ?? selectedJob : null;
    if (!j) {
      setChildren(details, h('span', { class: 'muted', text: 'No job selected.' }));
      return;
    }
    const t = j.totals;
    setChildren(
      details,
      h(
        'div',
        {},
        h('b', { text: `${OPERATION_LABELS[j.operation]} on ${pname(j.platform)} — ${JOB_STATE_LABELS[j.state]}` }),
        ` · ${plural(t.total, 'item')}: ${t.completed} done, ${t.failed} failed, ${t.skipped} skipped, ${t.canceled} canceled${t.partial ? `, ${t.partial} overwritten but not deleted` : ''}.`,
      ),
      j.pause ? h('div', { class: j.state === 'requires_attention' ? 'error-text' : '', text: j.pause.message }) : null,
      j.wait ? h('div', { text: j.wait.message }) : null,
      j.requiresConfirmation ? h('div', { class: 'error-text', text: 'Interrupted by a restart — resuming requires your confirmation.' }) : null,
      j.backupId ? h('div', { class: 'muted', text: 'An internal snapshot of these comments was saved before processing (see Backups).' }) : null,
    );
  }

  function renderButtons(): void {
    const j = selectedJob ? store.jobs.find((x) => x.id === selectedJob!.id) ?? selectedJob : null;
    const s = j?.state;
    pauseB.disabled = !(s === 'running' || s === 'pending');
    resumeB.disabled = !(s === 'paused' || s === 'requires_attention');
    stopB.disabled = !(s === 'running' || s === 'pending' || s === 'paused' || s === 'requires_attention');
    retryB.disabled = !(j && j.totals.failed > 0 && (s === 'completed' || s === 'paused' || s === 'requires_attention' || s === 'canceled'));
    removeB.disabled = !(s === 'completed' || s === 'canceled');
    showB.disabled = !j;
  }

  async function act(kind: 'pause' | 'resume' | 'stop' | 'retry' | 'remove'): Promise<void> {
    const j = selectedJob ? store.jobs.find((x) => x.id === selectedJob!.id) ?? selectedJob : null;
    if (!j) return;
    try {
      if (kind === 'pause') await store.client.api.pauseJob(j.id);
      else if (kind === 'resume') await resumeWithConfirmation(store, j);
      else if (kind === 'stop') {
        if (await confirmBox('Stop Operation', 'Stop this job? Remaining comments will be canceled.', { ok: 'Stop', cancel: 'Keep Running' })) await store.client.api.cancelJob(j.id);
      } else if (kind === 'retry') {
        const ok = await messageBox({
          title: 'Retry Failed Comments',
          kind: 'warning',
          message: `Retry ${plural(j.totals.failed, 'failed item')} in this ${OPERATION_LABELS[j.operation]} job? The signed-in account is checked again before each one.`,
          buttons: [
            { label: 'Retry', value: 'retry', default: true },
            { label: 'Cancel', value: 'cancel' },
          ],
          cancelValue: 'cancel',
        });
        if (ok === 'retry') await store.client.api.retryFailed(j.id, true);
      } else if (kind === 'remove') {
        await store.client.api.removeJob(j.id);
        await store.refreshJobs();
        void selectJob(null);
      }
    } catch (e) {
      await alertBox('Task Queue', 'error', errorMessage(e));
    }
  }

  const clearB = button({
    label: 'Clear Finished',
    variant: 'compact',
    onClick: async () => {
      const done = store.jobs.filter((j) => j.state === 'completed' || j.state === 'canceled');
      if (!done.length || !(await confirmBox('Clear Finished Jobs', `Remove ${plural(done.length, 'finished job')} from the history?`))) return;
      for (const j of done) await store.client.api.removeJob(j.id).catch(() => undefined);
      await store.refreshJobs();
      void selectJob(null);
    },
  });

  let taskRefresh: ReturnType<typeof setTimeout> | null = null;
  store.on('jobs', () => {
    jobs.setRows(store.jobs);
    renderButtons();
    renderDetails();
    if (selectedJob && !taskRefresh) {
      taskRefresh = setTimeout(async () => {
        taskRefresh = null;
        if (selectedJob) taskList.setRows((tasks = await store.client.api.listTasks(selectedJob.id)));
      }, 700);
    }
  });
  jobs.setRows(store.jobs);
  renderButtons();
  renderDetails();

  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: '6px', flex: '1', minHeight: '0' } },
    h('p', { style: { margin: '0' }, text: 'Jobs run one at a time. Each post or comment is processed in stages (E = overwrite, D = delete, V = verify) and every stage is saved, so interrupted jobs resume exactly where they stopped.' }),
    toolbar(pauseB, resumeB, stopB, separator(), retryB, removeB, clearB, separator(), showB),
    h('div', { style: { display: 'flex', flexDirection: 'column', flex: '1', minHeight: '140px' } }, jobs.root),
    details,
    h('div', { style: { display: 'flex', flexDirection: 'column', flex: '1.3', minHeight: '160px' } }, taskList.root),
  );
}
