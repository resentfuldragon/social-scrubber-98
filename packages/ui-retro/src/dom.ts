/**
 * Tiny DOM builder. It only ever creates elements and text nodes; there is
 * no way to pass an HTML string, which rules out markup injection from
 * platform content by construction.
 */

export type Child = Node | string | number | null | undefined | false | Child[];

export interface Props {
  class?: string | (string | false | null | undefined)[];
  id?: string;
  text?: string;
  title?: string;
  role?: string;
  type?: string;
  name?: string;
  value?: string;
  placeholder?: string;
  htmlFor?: string;
  href?: string;
  target?: string;
  rel?: string;
  disabled?: boolean;
  checked?: boolean;
  hidden?: boolean;
  tabIndex?: number;
  min?: string;
  max?: string;
  step?: string;
  rows?: number;
  aria?: Record<string, string | number | boolean | null | undefined>;
  data?: Record<string, string>;
  attrs?: Record<string, string | null | undefined>;
  style?: Partial<Record<string, string>>;
  on?: Partial<{ [K in keyof HTMLElementEventMap]: (ev: HTMLElementEventMap[K]) => void }>;
}

function applyChildren(el: Element, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) applyChildren(el, c);
    else if (typeof c === 'string' || typeof c === 'number') el.appendChild(document.createTextNode(String(c)));
    else el.appendChild(c);
  }
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const p = props;
  if (p.class) el.className = Array.isArray(p.class) ? p.class.filter(Boolean).join(' ') : p.class;
  if (p.id) el.id = p.id;
  if (p.text !== undefined) el.textContent = p.text;
  if (p.title) el.title = p.title;
  if (p.role) el.setAttribute('role', p.role);
  const anyEl = el as unknown as Record<string, unknown>;
  for (const k of ['type', 'name', 'value', 'placeholder', 'href', 'target', 'rel', 'min', 'max', 'step'] as const) {
    if (p[k] !== undefined) el.setAttribute(k, String(p[k]));
  }
  if (p.value !== undefined && 'value' in el) anyEl.value = p.value;
  if (p.htmlFor) el.setAttribute('for', p.htmlFor);
  if (p.disabled !== undefined) anyEl.disabled = p.disabled;
  if (p.checked !== undefined) anyEl.checked = p.checked;
  if (p.hidden !== undefined) el.hidden = p.hidden;
  if (p.tabIndex !== undefined) el.tabIndex = p.tabIndex;
  if (p.rows !== undefined) el.setAttribute('rows', String(p.rows));
  if (p.aria) for (const [k, v] of Object.entries(p.aria)) if (v !== null && v !== undefined) el.setAttribute(`aria-${k}`, String(v));
  if (p.data) for (const [k, v] of Object.entries(p.data)) el.dataset[k] = v;
  if (p.attrs) for (const [k, v] of Object.entries(p.attrs)) if (v !== null && v !== undefined) el.setAttribute(k, v);
  if (p.style) for (const [k, v] of Object.entries(p.style)) if (v !== undefined) el.style.setProperty(k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`), v);
  if (p.on) for (const [k, fn] of Object.entries(p.on)) if (fn) el.addEventListener(k, fn as EventListener);
  applyChildren(el, children);
  return el;
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function setChildren(el: Element, ...children: Child[]): void {
  clear(el);
  applyChildren(el, children);
}

export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** Render a label with an underlined accelerator, e.g. "&File" → <u>F</u>ile. */
export function accelLabel(label: string): { node: DocumentFragment; key: string | null; plain: string } {
  const frag = document.createDocumentFragment();
  const i = label.indexOf('&');
  const plain = label.replace('&', '');
  if (i < 0 || i === label.length - 1) {
    frag.appendChild(document.createTextNode(plain));
    return { node: frag, key: null, plain };
  }
  frag.appendChild(document.createTextNode(label.slice(0, i)));
  frag.appendChild(h('span', { class: 'accel', text: label[i + 1]! }));
  frag.appendChild(document.createTextNode(label.slice(i + 2)));
  return { node: frag, key: label[i + 1]!.toLowerCase(), plain };
}

let idCounter = 0;
export function uid(prefix = 'ss'): string {
  idCounter++;
  return `${prefix}-${idCounter}`;
}
