/**
 * Toolbar popup: a compact utility window with platform shortcuts, live
 * operation status and buttons to open the Control Panel or Settings.
 */
import '@ss98/ui-retro/retro.css';
import './popup.css';
import { OPERATION_LABELS } from '@ss98/shared-types';
import { button, fieldset, h, icon, progressBar, retroWindow, setChildren, setText } from '@ss98/ui-retro';
import { ControlClient, type PortFactory, errorMessage } from '../shared/client.ts';
import { appVersion, applyAppearance, openExtensionPage } from '../shared/env.ts';
import { countdown, formatDuration } from '../shared/format.ts';
import { platformIcon } from '../shared/platform-icons.ts';

export async function startPopup(mount: HTMLElement, portFactory?: PortFactory): Promise<void> {
  const client = new ControlClient(portFactory);
  const open = (hash: string) => () => {
    void openExtensionPage(`dashboard/index.html#${hash}`).then(() => window.close());
  };

  const statusText = h('div', { role: 'status', aria: { live: 'polite' } });
  const detail = h('div', { class: 'muted', style: { minHeight: '14px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } });
  const bar = progressBar('Operation progress');
  bar.root.hidden = true;
  const pauseBtn = button({ label: '&Pause', iconId: 'pause', variant: 'compact' });
  pauseBtn.hidden = true;
  const reviewBtn = button({ label: '&Review…', iconId: 'warning', variant: 'compact', onClick: open('queue') });
  reviewBtn.hidden = true;

  const platformButtons = h('div', { class: 'platform-buttons' });
  const body = h(
    'div',
    { class: 'popup-body' },
    h('div', { class: 'popup-header' }, icon('app', 32), h('div', {}, h('div', { class: 'popup-title', text: 'Social Scrubber 98' }), h('div', { class: 'muted', text: `Version ${appVersion()}` }))),
    fieldset('Platforms', platformButtons),
    fieldset('Status', statusText, bar.root, detail, h('div', { class: 'button-row' }, pauseBtn, reviewBtn)),
    h(
      'div',
      { class: 'dialog-buttons' },
      button({ label: 'Open &Control Panel', iconId: 'app16', variant: 'default', onClick: open('') }),
      button({ label: '&Settings', iconId: 'gear', onClick: open('settings') }),
    ),
  );
  const win = retroWindow({ title: 'Social Scrubber 98', iconId: 'app16', close: () => window.close() }, body);
  mount.appendChild(win.root);

  async function render(): Promise<void> {
    try {
      const o = await client.api.overview();
      applyAppearance(o.settings.appearance);
      setChildren(
        platformButtons,
        ...o.platforms.map((p) => {
          const signed = p.auth?.state === 'signed_in';
          const b = h(
            'button',
            { class: 'platform-button', type: 'button', on: { click: open(p.descriptor.id) }, data: { tip: `Open the ${p.descriptor.name} dashboard` } },
            icon(platformIcon(p.descriptor.iconId), 32),
            h('span', { text: p.descriptor.name }),
            h('span', { class: 'muted small', text: p.counts.discovered ? `${p.counts.discovered.toLocaleString()} found` : signed ? 'Signed in' : 'Not scanned' }),
          );
          return b;
        }),
      );
      const p = o.progress;
      const attention = o.attentionJobs[0];
      bar.root.hidden = !p;
      pauseBtn.hidden = !p && !attention;
      reviewBtn.hidden = !attention;
      if (p) {
        const name = o.platforms.find((x) => x.descriptor.id === p.platform)?.descriptor.name ?? p.platform;
        setText(statusText, `${OPERATION_LABELS[p.operation]} on ${name}: ${p.totals.completed + p.totals.failed + p.totals.skipped} of ${p.totals.total} (${p.percent}%)`);
        bar.set(p.percent);
        setText(detail, p.wait ? `${p.wait.message} ${countdown(p.wait.until)} left.` : `${p.stageLabel}${p.etaMs !== null ? ` — about ${formatDuration(p.etaMs)} left` : ''}`);
        setChildren(pauseBtn, icon('pause', 16), h('span', { text: 'Pause' }));
        pauseBtn.onclick = () => void client.api.pauseJob(p.jobId).then(render);
      } else if (attention) {
        setText(statusText, `${OPERATION_LABELS[attention.operation]} is paused.`);
        setText(detail, attention.pause?.message ?? '');
        pauseBtn.hidden = true;
      } else {
        setText(statusText, o.activeJobs ? `${o.activeJobs} job(s) queued or paused.` : 'Idle. No operations running.');
        setText(detail, '');
      }
    } catch (e) {
      setText(statusText, `Could not reach the background service: ${errorMessage(e)}`);
    }
  }

  let t: ReturnType<typeof setTimeout> | null = null;
  client.on((e) => {
    if (e.type === 'progress' || e.type === 'job' || e.type === 'attention' || e.type === 'scan' || e.type === 'connection') {
      if (t) return;
      t = setTimeout(() => {
        t = null;
        void render();
      }, 250);
    }
  });
  await render();
}
