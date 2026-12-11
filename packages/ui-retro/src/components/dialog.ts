import { type Child, h, uid } from '../dom.ts';
import { icon } from '../icons/index.ts';
import { retroWindow } from './basic.ts';

export interface DialogButton<V> {
  label: string;
  value: V;
  default?: boolean;
  disabled?: boolean;
  id?: string;
}

export interface DialogOptions<V> {
  title: string;
  iconId?: string;
  body: Child;
  buttons: DialogButton<V>[];
  /** Value returned when closed with Esc or the title-bar X. */
  cancelValue: V;
  wide?: boolean;
  /** Called before closing; return false to keep the dialog open. */
  beforeClose?: (value: V) => boolean | Promise<boolean>;
  onOpen?: (ctx: DialogContext<V>) => void;
  /** Element to focus first (defaults to the default button). */
  initialFocus?: () => HTMLElement | null;
  modal?: boolean;
}

export interface DialogContext<V> {
  root: HTMLElement;
  close(value: V): void;
  button(value: V): HTMLButtonElement | undefined;
  setTitle(t: string): void;
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Make a window draggable by its title bar (constrained to the viewport). */
function draggable(win: HTMLElement, handle: HTMLElement): void {
  let sx = 0;
  let sy = 0;
  let ox = 0;
  let oy = 0;
  let dx = 0;
  let dy = 0;
  handle.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    sx = e.clientX;
    sy = e.clientY;
    ox = dx;
    oy = dy;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent): void => {
      dx = ox + ev.clientX - sx;
      dy = oy + ev.clientY - sy;
      win.style.transform = `translate(${dx}px, ${dy}px)`;
    };
    const up = (): void => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });
}

export function openDialog<V>(o: DialogOptions<V>): { result: Promise<V>; ctx: DialogContext<V> } {
  let resolve!: (v: V) => void;
  const result = new Promise<V>((r) => (resolve = r));
  const previous = document.activeElement as HTMLElement | null;
  const btns = new Map<V, HTMLButtonElement>();
  let closing = false;
  const buttonRow = h('div', { class: 'dialog-buttons' });
  const close = async (v: V): Promise<void> => {
    if (closing) return;
    if (o.beforeClose && !(await o.beforeClose(v))) return;
    closing = true;
    layer.remove();
    document.removeEventListener('keydown', onKey, true);
    previous?.focus?.();
    resolve(v);
  };
  for (const b of o.buttons) {
    const el = h('button', { type: 'button', class: b.default ? 'default' : undefined, disabled: b.disabled, id: b.id, on: { click: () => void close(b.value) } }, b.label);
    btns.set(b.value, el);
    buttonRow.appendChild(el);
  }
  const win = retroWindow({ title: o.title, iconId: o.iconId, close: () => void close(o.cancelValue), class: ['dialog', o.wide ? 'wide' : ''].join(' ') }, o.body as Child, buttonRow);
  win.root.setAttribute('role', 'dialog');
  win.root.setAttribute('aria-modal', 'true');
  const descId = uid('dlgdesc');
  win.body.id = descId;
  win.root.setAttribute('aria-describedby', descId);
  draggable(win.root, win.titleBar);
  const layer = h('div', { class: ['dialog-layer', o.modal === false ? null : 'dim'] }, win.root);
  const ctx: DialogContext<V> = {
    root: win.root,
    close: (v) => void close(v),
    button: (v) => btns.get(v),
    setTitle: (t) => win.setTitle(t),
  };
  const onKey = (e: KeyboardEvent): void => {
    if (!layer.isConnected) return;
    // Only the top-most dialog handles keys.
    const layers = document.querySelectorAll('.dialog-layer');
    if (layers[layers.length - 1] !== layer) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      void close(o.cancelValue);
    } else if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLButtonElement)) {
      const def = o.buttons.find((b) => b.default);
      const el = def ? btns.get(def.value) : undefined;
      if (el && !el.disabled) {
        e.preventDefault();
        el.click();
      }
    } else if (e.key === 'Tab') {
      const f = [...win.root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null || x === document.activeElement);
      if (!f.length) return;
      const first = f[0]!;
      const last = f[f.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(layer);
  o.onOpen?.(ctx);
  const initial = o.initialFocus?.() ?? [...btns.entries()].find(([v]) => o.buttons.find((b) => b.value === v)?.default)?.[1] ?? win.root.querySelector<HTMLElement>(FOCUSABLE);
  initial?.focus();
  return { result, ctx };
}

export type MessageKind = 'warning' | 'error' | 'info' | 'question';

export function messageBox<V extends string>(o: { title: string; kind: MessageKind; message: Child; buttons: DialogButton<V>[]; cancelValue: V; wide?: boolean }): Promise<V> {
  const body = h('div', { class: 'message' }, icon(o.kind, 32), h('div', { class: 'message-text' }, o.message));
  return openDialog({ title: o.title, body, buttons: o.buttons, cancelValue: o.cancelValue, wide: o.wide }).result;
}

export function alertBox(title: string, kind: MessageKind, message: Child): Promise<'ok'> {
  return messageBox({ title, kind, message, buttons: [{ label: 'OK', value: 'ok', default: true }], cancelValue: 'ok' });
}

export function confirmBox(title: string, message: Child, opts: { kind?: MessageKind; ok?: string; cancel?: string } = {}): Promise<boolean> {
  return messageBox({
    title,
    kind: opts.kind ?? 'question',
    message,
    buttons: [
      { label: opts.ok ?? 'OK', value: 'ok', default: true },
      { label: opts.cancel ?? 'Cancel', value: 'cancel' },
    ],
    cancelValue: 'cancel',
  }).then((v) => v === 'ok');
}
