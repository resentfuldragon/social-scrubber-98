import { h, setChildren } from '../dom.ts';
import { icon } from '../icons/index.ts';

// --------------------------------------------------------------- scrollbar

/**
 * Classic vertical scrollbar (arrows, checkered track, bevelled thumb) driving
 * a natively scrolling element whose own scrollbar is hidden. Wheel, touch and
 * keyboard scrolling keep working natively.
 */
export function attachScrollbar(target: HTMLElement): { root: HTMLDivElement; update(): void } {
  const thumb = h('div', { class: 'vscroll-thumb' });
  const track = h('div', { class: 'vscroll-track' }, thumb);
  const step = (dir: number): void => {
    target.scrollTop += dir * 36;
  };
  const repeat = (dir: number) => (e: PointerEvent) => {
    e.preventDefault();
    step(dir);
    let t: ReturnType<typeof setTimeout> | null = setTimeout(function again() {
      step(dir);
      t = setTimeout(again, 50);
    }, 400);
    const stop = (): void => {
      if (t) clearTimeout(t);
      t = null;
      window.removeEventListener('pointerup', stop);
    };
    window.addEventListener('pointerup', stop);
  };
  const up = h('button', { tabIndex: -1, aria: { hidden: 'true' }, on: { pointerdown: repeat(-1) } }, icon('arrow-up', 7));
  const down = h('button', { tabIndex: -1, aria: { hidden: 'true' }, on: { pointerdown: repeat(1) } }, icon('arrow-down', 7));
  const root = h('div', { class: 'vscroll', aria: { hidden: 'true' } }, up, track, down);

  const update = (): void => {
    const { scrollHeight, clientHeight, scrollTop } = target;
    const th = track.clientHeight;
    if (scrollHeight <= clientHeight + 1 || th <= 0) {
      root.classList.add('disabled');
      up.disabled = down.disabled = true;
      return;
    }
    root.classList.remove('disabled');
    up.disabled = down.disabled = false;
    const size = Math.max(12, Math.round((clientHeight / scrollHeight) * th));
    const top = Math.round((scrollTop / (scrollHeight - clientHeight)) * (th - size));
    thumb.style.height = `${size}px`;
    thumb.style.top = `${top}px`;
  };

  track.addEventListener('pointerdown', (e) => {
    if (e.target === thumb) return;
    const r = thumb.getBoundingClientRect();
    target.scrollTop += (e.clientY < r.top ? -1 : 1) * target.clientHeight * 0.9;
  });
  thumb.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startTop = target.scrollTop;
    thumb.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent): void => {
      const th = track.clientHeight - thumb.offsetHeight;
      const ratio = (target.scrollHeight - target.clientHeight) / Math.max(1, th);
      target.scrollTop = startTop + (ev.clientY - startY) * ratio;
    };
    const stop = (): void => {
      thumb.removeEventListener('pointermove', move);
      thumb.removeEventListener('pointerup', stop);
    };
    thumb.addEventListener('pointermove', move);
    thumb.addEventListener('pointerup', stop);
  });
  target.addEventListener('scroll', update, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(update);
    ro.observe(target);
    ro.observe(track);
  }
  return { root, update };
}

// ---------------------------------------------------------------- list view

export interface Column<T> {
  id: string;
  label: string;
  width: number;
  /** One column may flex to fill remaining width. */
  flex?: boolean;
  render(row: T): Node | string;
  sortValue?(row: T): string | number | null;
  align?: 'left' | 'right';
}

export interface ListViewOptions<T> {
  ariaLabel: string;
  columns: Column<T>[];
  rowKey(row: T): string;
  checkable?: boolean;
  isChecked?(row: T): boolean;
  isCheckDisabled?(row: T): boolean;
  onToggle?(row: T, checked: boolean): void;
  onActivate?(row: T): void;
  onContextMenu?(row: T, ev: MouseEvent): void;
  onSortChange?(colId: string, dir: 'asc' | 'desc'): void;
  /** Called when the keyboard/mouse focus row changes (single-selection lists). */
  onFocusChange?(row: T | null): void;
  rowClass?(row: T): string | null;
  emptyText?: string;
  rowHeight?: number;
}

export interface ListView<T> {
  root: HTMLDivElement;
  setRows(rows: T[]): void;
  refresh(): void;
  setEmptyText(t: string): void;
  sorted(): T[];
  focused(): T | null;
  setSort(colId: string, dir: 'asc' | 'desc'): void;
}

const CHECK_COL = 24;

export function listView<T>(o: ListViewOptions<T>): ListView<T> {
  const rowH = o.rowHeight ?? 18;
  const widths = new Map(o.columns.map((c) => [c.id, c.width]));
  let rows: T[] = [];
  let view: T[] = [];
  let sortCol: string | null = null;
  let sortDir: 'asc' | 'desc' = 'asc';
  let focusIdx = -1;

  const header = h('div', { class: 'listview-header', role: 'row' });
  const rowsEl = h('div', { class: 'listview-rows', role: 'presentation' });
  const empty = h('div', { class: 'listview-empty', text: o.emptyText ?? 'No items.' });
  const body = h('div', { class: 'listview-body', tabIndex: 0, role: 'presentation' }, rowsEl, empty);
  const sb = attachScrollbar(body);
  const corner = h('div', { class: 'listview-corner' });
  const viewport = h('div', { class: 'listview-viewport' }, header, corner, body, sb.root);
  const root = h('div', { class: 'listview', role: 'grid', aria: { label: o.ariaLabel, rowcount: 0, multiselectable: o.checkable ? 'true' : null } }, viewport);

  const effectiveWidths = (): Map<string, number> => {
    const avail = body.clientWidth - (o.checkable ? CHECK_COL : 0);
    const fixed = o.columns.filter((c) => !c.flex).reduce((a, c) => a + (widths.get(c.id) ?? c.width), 0);
    const out = new Map(widths);
    const flex = o.columns.find((c) => c.flex);
    if (flex && avail > 0) out.set(flex.id, Math.max(flex.width, avail - fixed));
    return out;
  };

  const renderHeader = (): void => {
    const w = effectiveWidths();
    const cells: HTMLElement[] = [];
    if (o.checkable) {
      const allChecked = view.length > 0 && view.every((r) => o.isChecked?.(r) || o.isCheckDisabled?.(r));
      const some = view.some((r) => o.isChecked?.(r));
      const cb = h('input', { type: 'checkbox', checked: allChecked && some, aria: { label: 'Select all shown' } });
      cb.indeterminate = some && !allChecked;
      cb.addEventListener('change', () => {
        for (const r of view) if (!o.isCheckDisabled?.(r)) o.onToggle?.(r, cb.checked);
        refresh();
      });
      cells.push(h('div', { class: 'col', role: 'columnheader', style: { width: `${CHECK_COL}px`, padding: '0 4px' } }, h('label', { class: 'check' }, cb, h('span', { class: 'sr-only', text: 'Select all' }))));
    }
    for (const c of o.columns) {
      const sortable = !!c.sortValue;
      const btn = h(
        'button',
        {
          class: 'col',
          role: 'columnheader',
          aria: { sort: sortCol === c.id ? (sortDir === 'asc' ? 'ascending' : 'descending') : sortable ? 'none' : null },
          style: { width: `${w.get(c.id)}px` },
          on: sortable
            ? {
                click: () => {
                  if (sortCol === c.id) sortDir = sortDir === 'asc' ? 'desc' : 'asc';
                  else {
                    sortCol = c.id;
                    sortDir = c.id === 'date' ? 'desc' : 'asc';
                  }
                  o.onSortChange?.(sortCol, sortDir);
                  applySort();
                },
              }
            : {},
        },
        h('span', { text: c.label }),
        sortCol === c.id ? h('span', { class: 'sort', text: sortDir === 'asc' ? '▲' : '▼', aria: { hidden: 'true' } }) : null,
      );
      if (!c.flex) {
        const grip = h('span', { class: 'resize', aria: { hidden: 'true' } });
        grip.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const start = e.clientX;
          const startW = widths.get(c.id) ?? c.width;
          grip.setPointerCapture(e.pointerId);
          const move = (ev: PointerEvent): void => {
            widths.set(c.id, Math.max(40, startW + ev.clientX - start));
            refresh();
          };
          const up = (): void => {
            grip.removeEventListener('pointermove', move);
            grip.removeEventListener('pointerup', up);
          };
          grip.addEventListener('pointermove', move);
          grip.addEventListener('pointerup', up);
        });
        grip.addEventListener('click', (e) => e.stopPropagation());
        btn.appendChild(grip);
      }
      cells.push(btn);
    }
    setChildren(header, ...cells);
  };

  const renderRows = (): void => {
    const w = effectiveWidths();
    const total = view.length;
    rowsEl.style.height = `${total * rowH}px`;
    const first = Math.max(0, Math.floor(body.scrollTop / rowH) - 4);
    const visible = Math.ceil((body.clientHeight || 400) / rowH) + 8;
    const last = Math.min(total, first + visible);
    const out: HTMLElement[] = [];
    for (let i = first; i < last; i++) {
      const r = view[i]!;
      const checked = o.isChecked?.(r) ?? false;
      const extra = o.rowClass?.(r);
      const row = h('div', {
        class: ['listview-row', checked ? 'selected' : null, i === focusIdx ? 'focused' : null, extra],
        role: 'row',
        aria: { rowindex: i + 2, selected: o.checkable ? String(checked) : null },
        style: { top: `${i * rowH}px`, width: '100%' },
        data: { idx: String(i) },
      });
      if (o.checkable) {
        const disabled = o.isCheckDisabled?.(r) ?? false;
        const cb = h('input', { type: 'checkbox', checked, disabled, tabIndex: -1, aria: { label: 'Select row' } });
        cb.addEventListener('change', () => {
          o.onToggle?.(r, cb.checked);
          focusIdx = i;
          refresh();
        });
        row.appendChild(h('div', { class: 'cell', role: 'gridcell', style: { width: `${CHECK_COL}px`, padding: '0 4px' } }, h('label', { class: 'check' }, cb)));
      }
      for (const c of o.columns) {
        const content = c.render(r);
        row.appendChild(
          h(
            'div',
            { class: 'cell', role: 'gridcell', style: { width: `${w.get(c.id)}px`, justifyContent: c.align === 'right' ? 'flex-end' : 'flex-start' } },
            typeof content === 'string' ? h('span', { class: 'txt', text: content, title: content.length > 30 ? content : undefined }) : content,
          ),
        );
      }
      row.addEventListener('click', (e) => {
        if (focusIdx !== i) {
          focusIdx = i;
          o.onFocusChange?.(r);
        }
        if ((e.target as HTMLElement).closest('input')) return;
        if (o.checkable && !(o.isCheckDisabled?.(r) ?? false)) o.onToggle?.(r, !checked);
        refresh();
        body.focus({ preventScroll: true });
      });
      row.addEventListener('dblclick', () => o.onActivate?.(r));
      row.addEventListener('contextmenu', (e) => {
        if (!o.onContextMenu) return;
        e.preventDefault();
        focusIdx = i;
        renderRows();
        o.onContextMenu(r, e);
      });
      out.push(row);
    }
    setChildren(rowsEl, ...out);
    empty.hidden = total > 0;
    root.setAttribute('aria-rowcount', String(total + 1));
    sb.update();
  };

  const refresh = (): void => {
    renderHeader();
    renderRows();
  };

  const applySort = (): void => {
    view = [...rows];
    const col = o.columns.find((c) => c.id === sortCol);
    if (col?.sortValue) {
      const dir = sortDir === 'asc' ? 1 : -1;
      view.sort((a, b) => {
        const va = col.sortValue!(a);
        const vb = col.sortValue!(b);
        if (va === vb) return 0;
        if (va === null) return 1;
        if (vb === null) return -1;
        return (va < vb ? -1 : 1) * dir;
      });
    }
    refresh();
  };

  body.addEventListener('scroll', () => renderRows(), { passive: true });
  body.addEventListener('keydown', (e) => {
    if (!view.length) return;
    const page = Math.max(1, Math.floor(body.clientHeight / rowH) - 1);
    let next = focusIdx;
    if (e.key === 'ArrowDown') next = Math.min(view.length - 1, focusIdx + 1);
    else if (e.key === 'ArrowUp') next = Math.max(0, focusIdx - 1);
    else if (e.key === 'PageDown') next = Math.min(view.length - 1, focusIdx + page);
    else if (e.key === 'PageUp') next = Math.max(0, focusIdx - page);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = view.length - 1;
    else if (e.key === ' ' && focusIdx >= 0) {
      e.preventDefault();
      const r = view[focusIdx]!;
      if (o.checkable && !(o.isCheckDisabled?.(r) ?? false)) o.onToggle?.(r, !(o.isChecked?.(r) ?? false));
      refresh();
      return;
    } else if (e.key === 'Enter' && focusIdx >= 0) {
      o.onActivate?.(view[focusIdx]!);
      return;
    } else return;
    e.preventDefault();
    if (next !== focusIdx) {
      focusIdx = next;
      o.onFocusChange?.(view[next] ?? null);
    }
    const top = next * rowH;
    if (top < body.scrollTop) body.scrollTop = top;
    else if (top + rowH > body.scrollTop + body.clientHeight) body.scrollTop = top + rowH - body.clientHeight;
    renderRows();
  });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => refresh()).observe(body);

  return {
    root,
    setRows(next) {
      rows = next;
      if (focusIdx >= next.length) focusIdx = next.length - 1;
      applySort();
    },
    refresh,
    setEmptyText(t) {
      empty.textContent = t;
    },
    sorted: () => view,
    focused: () => (focusIdx >= 0 ? view[focusIdx] ?? null : null),
    setSort(colId, dir) {
      sortCol = colId;
      sortDir = dir;
      applySort();
    },
  };
}
