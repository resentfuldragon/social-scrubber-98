/**
 * Thin wrappers over browser-only capabilities used by the UI pages, so the
 * development harness can substitute them.
 */
import type { AppSettings, ExportedFileLike } from './types.ts';

export function applyAppearance(s: AppSettings['appearance']): void {
  const root = document.documentElement;
  root.dataset.theme = s.theme;
  root.dataset.reducedMotion = String(s.reducedMotion);
  root.dataset.strongFocus = String(s.strongFocus);
  document.body.classList.remove('ss-scale-125', 'ss-scale-150');
  if (s.scale !== 100) document.body.classList.add(`ss-scale-${s.scale}`);
}

/** Save a generated file through the browser's normal download flow. Nothing is uploaded. */
export function saveFile(f: ExportedFileLike): void {
  const blob = new Blob([f.content], { type: `${f.mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = f.filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function hasBrowser(): boolean {
  return typeof globalThis.browser !== 'undefined' && !!globalThis.browser?.runtime?.id;
}

export async function hasSitePermission(origins: string[]): Promise<boolean> {
  if (!hasBrowser() || !browser.permissions) return true;
  return browser.permissions.contains({ origins });
}

/** Must be called from a user gesture (click handler). */
export async function requestSitePermission(origins: string[]): Promise<boolean> {
  if (!hasBrowser() || !browser.permissions) return true;
  return browser.permissions.request({ origins });
}

export function extensionUrl(path: string): string {
  return hasBrowser() ? browser.runtime.getURL(path) : `/${path}`;
}

export async function openExtensionPage(path: string): Promise<void> {
  if (hasBrowser()) {
    const url = browser.runtime.getURL(path);
    const base = url.split('#')[0]!;
    // Reuse an open Control Panel tab (found without the "tabs" permission).
    const views = browser.extension?.getViews?.({ type: 'tab' }) ?? [];
    const view = views.find((v) => v.location.href.split('#')[0] === base);
    if (view) {
      const tab = await (view as unknown as { browser: typeof browser }).browser.tabs.getCurrent();
      if (tab?.id !== undefined) {
        await browser.tabs.update(tab.id, { active: true });
        if (tab.windowId !== undefined) await browser.windows.update(tab.windowId, { focused: true });
        const hash = path.includes('#') ? `#${path.split('#')[1]}` : '';
        if (hash && view.location.hash !== hash) view.location.hash = hash;
        return;
      }
    }
    await browser.tabs.create({ url });
  } else {
    window.open(`/${path}`, '_blank');
  }
}

export function appVersion(): string {
  return hasBrowser() ? browser.runtime.getManifest().version : 'dev';
}
