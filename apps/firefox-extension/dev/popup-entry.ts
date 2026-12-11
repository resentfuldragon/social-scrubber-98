import './harness.css';
import { startPopup } from '../src/popup/main.ts';
import { harnessPortFactory, harnessService } from './harness-service.ts';

// Optional: ?running=1 starts a fixture job so the popup shows live progress.
async function boot(): Promise<void> {
  if (location.search.includes('running=1')) {
    const svc = await harnessService();
    await svc.startScan('reddit', 'full');
    while ((await svc.overview()).platforms.find((p) => p.descriptor.id === 'reddit')!.scan.state === 'running') await new Promise((r) => setTimeout(r, 50));
    const items = (await svc.listItems('reddit')).items.slice(0, 120).map((v) => v.item.id);
    await svc.createJob({ platform: 'reddit', operation: 'scramble_delete', itemIds: items, expectedAccountId: 't2_fixture', replacement: { mode: 'lorem' }, confirmation: { acknowledged: true, typed: 'DELETE' } });
  }
  await startPopup(document.getElementById('app')!, harnessPortFactory);
}
void boot();
