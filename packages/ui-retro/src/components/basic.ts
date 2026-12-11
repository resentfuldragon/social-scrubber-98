import { type Child, accelLabel, h, setChildren, uid } from '../dom.ts';
import { icon } from '../icons/index.ts';

// ------------------------------------------------------------------ window

export interface WindowOptions {
  title: string;
  iconId?: string;
  help?: () => void;
  minimize?: () => void;
  maximize?: () => void;
  close?: () => void;
  maximized?: boolean;
  class?: string;
}

export interface RetroWindow {
  root: HTMLDivElement;
  titleBar: HTMLDivElement;
  body: HTMLDivElement;
  setTitle(t: string): void;
  setMaximized(m: boolean): void;
}

export function retroWindow(o: WindowOptions, ...children: Child[]): RetroWindow {
  const titleText = h('div', { class: 'title-bar-text', id: uid('wt'), text: o.title });
  const controls = h('div', { class: 'title-bar-controls' });
  let maxBtn: HTMLButtonElement | null = null;
  if (o.help) controls.appendChild(h('button', { aria: { label: 'Help' }, title: 'Help', on: { click: o.help } }, icon('ctl-help')));
  if (o.minimize) controls.appendChild(h('button', { aria: { label: 'Minimize' }, title: 'Minimize', on: { click: o.minimize } }, icon('ctl-min')));
  if (o.maximize) {
    maxBtn = h('button', { aria: { label: 'Maximize' }, title: 'Maximize', on: { click: o.maximize } }, icon(o.maximized ? 'ctl-restore' : 'ctl-max'));
    controls.appendChild(maxBtn);
  }
  if (o.close) controls.appendChild(h('button', { aria: { label: 'Close' }, title: 'Close', on: { click: o.close } }, icon('ctl-close')));
  const titleBar = h('div', { class: 'title-bar' }, o.iconId ? icon(o.iconId, 16) : null, titleText, controls);
  const body = h('div', { class: 'window-body' }, ...children);
  const root = h('div', { class: ['window', o.class], role: 'group', aria: { labelledby: titleText.id } }, titleBar, body);
  return {
    root,
    titleBar,
    body,
    setTitle: (t) => {
      titleText.textContent = t;
    },
    setMaximized: (m) => {
      if (!maxBtn) return;
      setChildren(maxBtn, icon(m ? 'ctl-restore' : 'ctl-max'));
      maxBtn.setAttribute('aria-label', m ? 'Restore' : 'Maximize');
      maxBtn.title = m ? 'Restore' : 'Maximize';
    },
  };
}

// ------------------------------------------------------------------ buttons

export interface ButtonOptions {
  label: string;
  iconId?: string;
  onClick?: (ev: MouseEvent) => void;
  variant?: 'normal' | 'default' | 'compact' | 'tool';
  title?: string;
  disabled?: boolean;
  /** Hide the text label visually (tool buttons); it stays available to assistive tech. */
  iconOnly?: boolean;
}

export function button(o: ButtonOptions): HTMLButtonElement {
  const { node, plain } = accelLabel(o.label);
  const label = o.iconOnly ? h('span', { class: 'sr-only' }, node) : h('span', {}, node);
  const b = h(
    'button',
    {
      type: 'button',
      class: [o.variant && o.variant !== 'normal' ? o.variant : null],
      disabled: o.disabled,
      data: o.title ? { tip: o.title } : {},
      on: o.onClick ? { click: o.onClick } : {},
    },
    o.iconId ? icon(o.iconId, 16) : null,
    label,
  );
  if (o.iconOnly) b.setAttribute('aria-label', plain);
  return b;
}

// ------------------------------------------------------------------ fields

export function checkbox(label: Child, checked: boolean, onChange: (v: boolean) => void, opts: { disabled?: boolean; title?: string } = {}): { root: HTMLLabelElement; input: HTMLInputElement } {
  const input = h('input', { type: 'checkbox', checked, disabled: opts.disabled, on: { change: () => onChange(input.checked) } });
  const root = h('label', { class: 'check', data: opts.title ? { tip: opts.title } : {} }, input, h('span', {}, label));
  return { root, input };
}

export interface RadioOption<V extends string> {
  value: V;
  label: Child;
  disabled?: boolean;
  title?: string;
}

export function radioGroup<V extends string>(name: string, options: RadioOption<V>[], value: V, onChange: (v: V) => void, opts: { label?: string; inline?: boolean } = {}): { root: HTMLDivElement; set(v: V): void; get(): V; setDisabled(v: V, d: boolean): void } {
  const inputs = new Map<V, HTMLInputElement>();
  const groupName = uid(name);
  const root = h('div', { role: 'radiogroup', aria: { label: opts.label }, class: opts.inline ? 'button-row' : undefined, style: opts.inline ? {} : { display: 'flex', flexDirection: 'column', gap: '2px' } });
  for (const o of options) {
    const input = h('input', { type: 'radio', name: groupName, value: o.value, checked: o.value === value, disabled: o.disabled, on: { change: () => input.checked && onChange(o.value) } });
    inputs.set(o.value, input);
    root.appendChild(h('label', { class: 'radio', data: o.title ? { tip: o.title } : {} }, input, h('span', {}, o.label)));
  }
  return {
    root,
    set(v) {
      for (const [k, i] of inputs) i.checked = k === v;
    },
    get() {
      for (const [k, i] of inputs) if (i.checked) return k;
      return value;
    },
    setDisabled(v, d) {
      const i = inputs.get(v);
      if (i) i.disabled = d;
    },
  };
}

export function fieldset(legend: string, ...children: Child[]): HTMLFieldSetElement {
  return h('fieldset', {}, h('legend', { text: legend }), ...children);
}

export function fieldRow(label: string, control: HTMLElement, opts: { stacked?: boolean; hint?: string } = {}): HTMLDivElement {
  if (!control.id) control.id = uid('f');
  return h(
    'div',
    { class: ['field-row', opts.stacked ? 'stacked' : null] },
    h('label', { htmlFor: control.id, text: label }),
    control,
    opts.hint ? h('span', { class: 'muted', text: opts.hint }) : null,
  );
}

export function select<V extends string>(options: { value: V; label: string }[], value: V, onChange: (v: V) => void, ariaLabel?: string): HTMLSelectElement {
  const s = h('select', { aria: { label: ariaLabel }, on: { change: () => onChange(s.value as V) } }, ...options.map((o) => h('option', { value: o.value, text: o.label })));
  s.value = value;
  return s;
}

// ----------------------------------------------------------------- progress

export interface ProgressBar {
  root: HTMLDivElement;
  /** 0–100, or null for indeterminate. */
  set(percent: number | null, label?: string): void;
}

export function progressBar(ariaLabel = 'Progress'): ProgressBar {
  const fill = h('div', { class: 'progress-fill' });
  const root = h('div', { class: 'progress', role: 'progressbar', aria: { label: ariaLabel, valuemin: 0, valuemax: 100, valuenow: 0 } }, fill);
  let value = 0;
  const SEG = 10; // 8px block + 2px gap
  const apply = (): void => {
    const inner = root.clientWidth - 6;
    if (inner <= 0) {
      fill.style.width = `${value}%`;
      return;
    }
    // Whole blocks only, like the classic control; a block appears only once it is fully earned.
    const blocks = Math.floor((inner * value) / 100 / SEG + 0.2);
    fill.style.width = `${Math.max(0, Math.min(inner, blocks * SEG - 2))}px`;
  };
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(apply).observe(root);
  return {
    root,
    set(p, label) {
      if (p === null) {
        root.classList.add('indeterminate');
        root.removeAttribute('aria-valuenow');
      } else {
        root.classList.remove('indeterminate');
        value = Math.max(0, Math.min(100, p));
        root.setAttribute('aria-valuenow', String(Math.floor(value)));
        apply();
      }
      if (label) root.setAttribute('aria-valuetext', label);
    },
  };
}

// --------------------------------------------------------------- status bar

export function statusBar(fields: { id: string; width?: string; fixed?: boolean }[]): { root: HTMLDivElement; set(id: string, ...content: Child[]): void } {
  const map = new Map<string, HTMLDivElement>();
  const root = h('div', { class: 'status-bar', role: 'status', aria: { live: 'polite' } });
  for (const f of fields) {
    const el = h('div', { class: ['status-bar-field', f.fixed ? 'fixed' : null], style: f.width ? { width: f.width } : {} });
    map.set(f.id, el);
    root.appendChild(el);
  }
  return {
    root,
    set(id, ...content) {
      const el = map.get(id);
      if (el) setChildren(el, ...content);
    },
  };
}

// ------------------------------------------------------------------ toolbar

export function toolbar(...children: Child[]): HTMLDivElement {
  return h('div', { class: 'toolbar', role: 'toolbar' }, ...children);
}

export function separator(): HTMLDivElement {
  return h('div', { class: 'separator-v', role: 'separator', aria: { orientation: 'vertical' } });
}

// -------------------------------------------------------------------- tabs

export interface TabSpec {
  id: string;
  label: string;
  iconId?: string;
}

export interface Tabs {
  root: HTMLDivElement;
  panel: HTMLDivElement;
  select(id: string, focus?: boolean): void;
  selected(): string;
}

export function tabs(specs: TabSpec[], onSelect: (id: string) => void, initial?: string): Tabs {
  const list = h('div', { class: 'tab-list', role: 'tablist' });
  const panel = h('div', { class: 'tab-panel', role: 'tabpanel', id: uid('panel'), tabIndex: -1 });
  const btns = new Map<string, HTMLButtonElement>();
  let current = initial ?? specs[0]?.id ?? '';
  const sel = (id: string, focus = false) => {
    if (!btns.has(id)) return;
    current = id;
    for (const [k, b] of btns) {
      const on = k === id;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on) panel.setAttribute('aria-labelledby', b.id);
    }
    if (focus) btns.get(id)!.focus();
    onSelect(id);
  };
  specs.forEach((s, i) => {
    const b = h('button', { role: 'tab', id: uid('tab'), aria: { selected: false, controls: panel.id }, tabIndex: -1, on: { click: () => sel(s.id) } }, s.iconId ? icon(s.iconId, 16) : null, h('span', { text: s.label }));
    b.addEventListener('keydown', (e) => {
      let next = -1;
      if (e.key === 'ArrowRight') next = (i + 1) % specs.length;
      else if (e.key === 'ArrowLeft') next = (i - 1 + specs.length) % specs.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = specs.length - 1;
      if (next >= 0) {
        e.preventDefault();
        sel(specs[next]!.id, true);
      }
    });
    btns.set(s.id, b);
    list.appendChild(b);
  });
  const root = h('div', { class: 'tabs' }, list, panel);
  // Defer the initial selection so callers can finish wiring.
  queueMicrotask(() => sel(current));
  return { root, panel, select: sel, selected: () => current };
}
