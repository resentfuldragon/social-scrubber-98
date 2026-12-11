import { accelLabel, h } from '../dom.ts';

export type MenuItem =
  | {
      label: string;
      shortcut?: string;
      onSelect: () => void;
      disabled?: () => boolean;
      checked?: () => boolean;
    }
  | 'separator';

export interface MenuSpec {
  label: string;
  items: MenuItem[];
}

function renderItems(items: MenuItem[], close: () => void): { popup: HTMLDivElement; focusables: HTMLElement[] } {
  const popup = h('div', { class: 'menu-popup', role: 'menu' });
  const focusables: HTMLElement[] = [];
  for (const it of items) {
    if (it === 'separator') {
      popup.appendChild(h('div', { class: 'menu-sep', role: 'separator' }));
      continue;
    }
    const disabled = it.disabled?.() ?? false;
    const checked = it.checked?.();
    const { node } = accelLabel(it.label);
    const el = h(
      'div',
      {
        role: checked === undefined ? 'menuitem' : 'menuitemcheckbox',
        tabIndex: -1,
        aria: { disabled: disabled ? 'true' : null, checked: checked === undefined ? null : String(checked) },
      },
      h('span', { class: 'menu-check' }),
      h('span', {}, node),
      h('span', { class: 'shortcut', text: it.shortcut ?? '' }),
    );
    const activate = (): void => {
      if (disabled) return;
      close();
      it.onSelect();
    };
    el.addEventListener('click', activate);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activate();
      }
    });
    el.addEventListener('mouseenter', () => el.focus());
    focusables.push(el);
    popup.appendChild(el);
  }
  popup.addEventListener('keydown', (e) => {
    const i = focusables.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusables[(i + 1) % focusables.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      focusables[(i - 1 + focusables.length) % focusables.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusables[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      focusables[focusables.length - 1]?.focus();
    } else if (e.key.length === 1) {
      const k = e.key.toLowerCase();
      const hit = focusables.find((f) => f.querySelector('.accel')?.textContent?.toLowerCase() === k);
      hit?.click();
    }
  });
  return { popup, focusables };
}

/** Classic menu bar with keyboard support (Alt+letter, arrows, Esc). */
export function menuBar(menus: MenuSpec[]): HTMLDivElement {
  const bar = h('div', { class: 'menu-bar', role: 'menubar' });
  const roots: { btn: HTMLButtonElement; wrap: HTMLDivElement; spec: MenuSpec; key: string | null }[] = [];
  let open: number | null = null;
  let popup: HTMLDivElement | null = null;

  const close = (refocus = false): void => {
    if (open === null) return;
    const r = roots[open]!;
    r.btn.setAttribute('aria-expanded', 'false');
    popup?.remove();
    popup = null;
    if (refocus) r.btn.focus();
    open = null;
  };

  const openMenu = (i: number, focusFirst = true): void => {
    close();
    const r = roots[i]!;
    open = i;
    r.btn.setAttribute('aria-expanded', 'true');
    const built = renderItems(r.spec.items, () => close(true));
    popup = built.popup;
    popup.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close(true);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        openMenu((i + 1) % roots.length);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        openMenu((i - 1 + roots.length) % roots.length);
      } else if (e.key === 'Tab') close();
    });
    r.wrap.appendChild(popup);
    if (focusFirst) built.focusables[0]?.focus();
  };

  menus.forEach((spec, i) => {
    const { node, key } = accelLabel(spec.label);
    const btn = h('button', { role: 'menuitem', aria: { haspopup: 'menu', expanded: 'false' }, tabIndex: i === 0 ? 0 : -1 }, h('span', {}, node));
    const wrap = h('div', { class: 'menu-root' }, btn);
    btn.addEventListener('click', () => (open === i ? close() : openMenu(i)));
    btn.addEventListener('mouseenter', () => {
      if (open !== null && open !== i) openMenu(i, false);
    });
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openMenu(i);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        roots[(i + 1) % roots.length]!.btn.focus();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        roots[(i - 1 + roots.length) % roots.length]!.btn.focus();
      }
    });
    roots.push({ btn, wrap, spec, key });
    bar.appendChild(wrap);
  });

  document.addEventListener('mousedown', (e) => {
    if (open !== null && !bar.contains(e.target as Node)) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.length === 1) {
      const idx = roots.findIndex((r) => r.key === e.key.toLowerCase());
      if (idx >= 0) {
        e.preventDefault();
        openMenu(idx);
      }
    } else if (e.key === 'F10' && !e.shiftKey) {
      e.preventDefault();
      roots[0]?.btn.focus();
    }
  });
  return bar;
}

/** Context menu at a screen position. Returns a function that closes it. */
export function showContextMenu(x: number, y: number, items: MenuItem[]): () => void {
  const layer = h('div', { class: 'context-menu' });
  const close = (): void => {
    layer.remove();
    document.removeEventListener('mousedown', outside, true);
  };
  const { popup, focusables } = renderItems(items, close);
  popup.style.position = 'static';
  layer.appendChild(popup);
  document.body.appendChild(layer);
  const rect = popup.getBoundingClientRect();
  layer.style.left = `${Math.min(x, window.innerWidth - rect.width - 4)}px`;
  layer.style.top = `${Math.min(y, window.innerHeight - rect.height - 4)}px`;
  const outside = (e: MouseEvent): void => {
    if (!layer.contains(e.target as Node)) close();
  };
  document.addEventListener('mousedown', outside, true);
  popup.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      close();
    }
  });
  focusables[0]?.focus();
  return close;
}
