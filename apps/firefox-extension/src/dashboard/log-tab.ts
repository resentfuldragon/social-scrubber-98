import { type LogEntry, type LogLevel, type LogOperation, type LogQuery, LOG_LEVELS } from '@ss98/shared-types';
import { alertBox, attachScrollbar, button, checkbox, confirmBox, h, select, separator, setChildren, setText, toolbar } from '@ss98/ui-retro';
import type { Store } from './store.ts';
import { errorMessage } from '../shared/client.ts';
import { saveFile } from '../shared/env.ts';

const OPS: { value: '' | LogOperation; label: string }[] = [
  { value: '', label: 'All operations' },
  { value: 'scan', label: 'Scans' },
  { value: 'delete', label: 'Delete' },
  { value: 'scramble', label: 'Scramble' },
  { value: 'scramble_delete', label: 'Scramble and Delete' },
  { value: 'backup', label: 'Backups' },
  { value: 'auth', label: 'Sign-in' },
  { value: 'settings', label: 'Settings' },
  { value: 'data', label: 'Data removal' },
  { value: 'system', label: 'System' },
];

/** Activity log styled after a Notepad / console window. */
export function logTab(store: Store): HTMLElement {
  const q: LogQuery = { levels: [...LOG_LEVELS], limit: 3000 };
  const platformSel = select<string>([{ value: '', label: 'All platforms' }], '', (v) => {
    q.platform = v || null;
    void load();
  }, 'Platform');
  const opSel = select<'' | LogOperation>(OPS, '', (v) => {
    q.operation = v || null;
    void load();
  }, 'Operation');
  const levelBoxes = LOG_LEVELS.map((l) =>
    checkbox(l, true, (on) => {
      const set = new Set(q.levels);
      if (on) set.add(l);
      else set.delete(l);
      q.levels = LOG_LEVELS.filter((x) => set.has(x));
      void load();
    }),
  );
  const search = h('input', { type: 'search', placeholder: 'Find…', aria: { label: 'Search log' }, style: { width: '160px' } });
  let st: ReturnType<typeof setTimeout> | null = null;
  search.addEventListener('input', () => {
    if (st) clearTimeout(st);
    st = setTimeout(() => {
      q.search = search.value;
      void load();
    }, 250);
  });

  const lines = h('div', { class: 'console', role: 'log', aria: { live: 'off', label: 'Activity log' }, tabIndex: 0, style: { padding: '4px 6px', overflow: 'auto', scrollbarWidth: 'none', flex: '1', minHeight: '0' } });
  const sb = attachScrollbar(lines);
  const frame = h('div', { class: 'panel-sunken', style: { display: 'flex', flex: '1', minHeight: '200px', padding: '2px' } }, lines, sb.root);
  const count = h('span', { class: 'muted' });

  function line(e: LogEntry): HTMLElement {
    const where = [e.platform, e.operation].filter(Boolean).join('/');
    return h('div', { class: `lvl-${e.level}` }, `${e.ts.replace('T', ' ').slice(0, 19)} [${e.level}]${where ? ` (${where})` : ''} ${e.message}`);
  }

  function matches(e: LogEntry): boolean {
    if (q.platform && e.platform !== q.platform) return false;
    if (q.operation && e.operation !== q.operation) return false;
    if (q.levels && !q.levels.includes(e.level as LogLevel)) return false;
    if (q.search && !e.message.toLowerCase().includes(q.search.toLowerCase())) return false;
    return true;
  }

  async function load(): Promise<void> {
    const entries = await store.client.api.queryLogs(q);
    setChildren(lines, ...entries.map(line));
    if (!entries.length) lines.appendChild(h('div', { class: 'muted', text: '(no matching log entries)' }));
    setText(count, `${entries.length.toLocaleString()} entr${entries.length === 1 ? 'y' : 'ies'}`);
    lines.scrollTop = lines.scrollHeight;
    sb.update();
  }

  store.on('log', (detail) => {
    const e = detail as LogEntry;
    if (!matches(e)) return;
    const atBottom = lines.scrollTop + lines.clientHeight >= lines.scrollHeight - 4;
    lines.querySelector('.muted')?.remove();
    lines.appendChild(line(e));
    while (lines.childElementCount > 3000) lines.firstElementChild?.remove();
    if (atBottom) lines.scrollTop = lines.scrollHeight;
    sb.update();
  });
  store.on('overview', () => {
    const cur = platformSel.value;
    setChildren(platformSel, h('option', { value: '', text: 'All platforms' }), ...(store.overview?.platforms ?? []).map((p) => h('option', { value: p.descriptor.id, text: p.descriptor.name })));
    platformSel.value = cur;
  });

  const exportAs = (format: 'txt' | 'json') => async () => {
    try {
      saveFile(await store.client.api.exportLogs(format, q));
    } catch (e) {
      await alertBox('Export Log', 'error', errorMessage(e));
    }
  };

  void load();
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: '6px', flex: '1', minHeight: '0' } },
    toolbar(
      platformSel,
      opSel,
      search,
      separator(),
      button({ label: 'Export .&txt', iconId: 'notepad', variant: 'compact', onClick: exportAs('txt') }),
      button({ label: 'Export .&json', iconId: 'floppy', variant: 'compact', onClick: exportAs('json') }),
      button({
        label: 'C&lear Log…',
        iconId: 'trash',
        variant: 'compact',
        onClick: async () => {
          if (!(await confirmBox('Clear Activity Log', 'Delete all activity log entries? This cannot be undone.', { kind: 'warning', ok: 'Clear' }))) return;
          await store.client.api.clearLogs();
          await load();
        },
      }),
    ),
    h('div', { class: 'button-row' }, 'Show:', ...levelBoxes.map((b) => b.root), h('span', { style: { flex: '1' } }), count),
    frame,
    h('p', { class: 'muted', style: { margin: '0' }, text: 'The log never contains passwords, cookies, session tokens or comment text. Account names are partially masked.' }),
  );
}
