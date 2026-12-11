import '@ss98/ui-retro/retro.css';
import { h, installTooltips, retroWindow } from '@ss98/ui-retro';
import { ControlClient, errorMessage } from '../shared/client.ts';
import { applyAppearance, openExtensionPage } from '../shared/env.ts';
import { settingsSheet } from './settings-sheet.ts';

/** Firefox options page: the same property sheet as the Control Panel's Settings tab. */
async function start(): Promise<void> {
  installTooltips();
  const mount = document.getElementById('app')!;
  mount.style.cssText = 'display:flex;justify-content:center;padding:24px 8px';
  const client = new ControlClient();
  try {
    const o = await client.api.overview();
    applyAppearance(o.settings.appearance);
    const sheet = settingsSheet(client.api, o.settings, o.platforms.map((p) => p.descriptor), () => void openExtensionPage('dashboard/index.html'));
    const win = retroWindow({ title: 'Social Scrubber 98 Properties', iconId: 'gear', close: () => window.close() }, sheet);
    win.root.style.width = 'min(660px, 100%)';
    mount.appendChild(win.root);
  } catch (e) {
    mount.appendChild(h('div', { class: 'window' }, h('div', { class: 'window-body', text: `Could not load settings: ${errorMessage(e)}` })));
  }
}

void start();
