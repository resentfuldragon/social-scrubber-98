import { h } from '../dom.ts';

/**
 * Classic yellow tooltips for any element with `data-tip`. Shown after a
 * short hover delay or on keyboard focus; the text is also exposed through
 * aria-description so it is not mouse-only.
 */
export function installTooltips(root: Document = document): void {
  const tip = h('div', { class: 'tooltip', role: 'tooltip', hidden: true });
  root.body.appendChild(tip);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let owner: HTMLElement | null = null;

  const hide = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    tip.hidden = true;
    owner = null;
  };
  const show = (el: HTMLElement, x: number, y: number): void => {
    const text = el.dataset.tip;
    if (!text) return;
    tip.textContent = text;
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(2, Math.min(x, window.innerWidth - r.width - 4))}px`;
    tip.style.top = `${Math.min(y + 18, window.innerHeight - r.height - 4)}px`;
  };
  const target = (e: Event): HTMLElement | null => (e.target instanceof Element ? (e.target.closest('[data-tip]') as HTMLElement | null) : null);

  root.addEventListener('pointerover', (e) => {
    const el = target(e);
    if (el === owner) return;
    hide();
    if (!el) return;
    owner = el;
    if (!el.hasAttribute('aria-description')) el.setAttribute('aria-description', el.dataset.tip ?? '');
    const { clientX, clientY } = e as PointerEvent;
    timer = setTimeout(() => show(el, clientX, clientY), 600);
  });
  root.addEventListener('pointerout', (e) => {
    if (owner && !owner.contains((e as PointerEvent).relatedTarget as Node)) hide();
  });
  root.addEventListener('focusin', (e) => {
    const el = target(e);
    hide();
    if (!el || !(el as HTMLElement).matches(':focus-visible')) return;
    owner = el;
    const r = el.getBoundingClientRect();
    timer = setTimeout(() => show(el, r.left, r.bottom - 14), 400);
  });
  root.addEventListener('focusout', hide);
  root.addEventListener('pointerdown', hide);
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide();
  });
}
