/**
 * UI end-to-end run + screenshots against the development harness (fixture
 * data, Chromium via Playwright). Exercises the real Control Panel code:
 * scan → filter → select → confirm → run → progress → queue → log → backups.
 *
 *   node apps/firefox-extension/dev/ui-e2e.ts [--scale=2]
 *
 * Screenshots go to apps/firefox-extension/dev/screenshots/.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
// Playwright is pre-installed globally in CI/dev containers; it is intentionally not a project dependency.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { chromium } = require('playwright') as { chromium: any };
type Msg = { type(): string; text(): string };
const DIR = import.meta.dirname;
const OUT = join(DIR, 'screenshots');
const scale = Number(process.argv.find((a) => a.startsWith('--scale='))?.split('=')[1] ?? 1);

declare function statusCells(platformName: string): string[];

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`UI E2E assertion failed: ${msg}`);
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const server = await createServer({ configFile: join(DIR, 'vite.harness.config.ts') });
  await server.listen();
  const base = server.resolvedUrls!.local[0]!;
  const browser = await chromium.launch();
  const errors: string[] = [];
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 880 }, deviceScaleFactor: scale, acceptDownloads: true });
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m: Msg) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
    const shot = (name: string) => page.screenshot({ path: join(OUT, `${name}.png`) });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const selectedCount = async (panel: any): Promise<number> => Number(String(await panel.getByText(/^Selected: [\d,]+$/).textContent()).replace(/\D/g, ''));
    // Wait for *this* job: the panel's counter reaches the selection, the progress window says Done,
    // and no row in the list is still shown as queued.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const waitForJobEnd = async (panel: any, count: number, platformName: string): Promise<void> => {
      await panel.getByText(`Processed: ${count.toLocaleString()}`, { exact: true }).waitFor({ timeout: 240_000 });
      await page.getByRole('dialog', { name: 'Operation progress', exact: true }).getByText('Done.', { exact: true }).waitFor({ timeout: 30_000 });
      await page.waitForFunction((name: string) => !statusCells(name).includes('Queued'), platformName, { timeout: 10_000 });
    };
    // Status texts of the rendered rows on one platform's page (found through its summary bar, because
    // tab pages, including the Settings sub-pages, are added to the document in the order they are opened).
    await page.addInitScript(() => {
      (globalThis as unknown as { statusCells: (n: string) => string[] }).statusCells = (name: string) => {
        const panel = document.querySelector(`[aria-label="${name} summary"]`)?.parentElement;
        return [...(panel?.querySelectorAll('[role="grid"] [role="gridcell"]') ?? [])].map((c) => c.textContent?.trim() ?? '');
      };
    });


    await page.goto(`${base}dashboard.html#reddit`);
    await page.getByRole('tab', { name: 'Reddit', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Scan All', exact: true }).click();
    await page.getByText('Discovered: 320').waitFor({ timeout: 20_000 });
    await page.getByText(/Scan complete/).waitFor();
    await page.getByText('320 of 320 comments and posts match.').waitFor();
    await shot('01-reddit-scanned');

    // Posts only: titles are shown, and the list is limited to posts.
    await page.getByRole('radio', { name: 'Posts', exact: true }).check();
    await page.getByText('40 of 40 posts match.').waitFor();
    await shot('01b-reddit-posts');

    // Comments only, one subreddit, select the matches.
    await page.getByRole('radio', { name: 'Comments', exact: true }).check();
    await page.getByLabel('In subreddits:', { exact: true }).fill('askhistorians');
    await page.getByText('80 of 280 comments match.').waitFor();
    await page.getByRole('button', { name: 'Select Matching', exact: true }).click();
    await page.getByText('Selected: 80').waitFor();
    await page.getByRole('radio', { name: 'Scramble and Delete', exact: true }).check();
    await shot('02-reddit-filtered-selected');

    await page.getByRole('button', { name: /Start Operation/ }).click();
    const dlg = page.getByRole('dialog', { name: /Confirm Scramble and Delete/ });
    await dlg.waitFor();
    assert(await dlg.getByRole('button', { name: /Start Scramble and Delete/ }).isDisabled(), 'Start must be disabled before acknowledging');
    await dlg.getByText('u/fixture_user').first().waitFor();
    await shot('03-confirm-dialog');
    await dlg.getByRole('checkbox', { name: /cannot be undone/ }).check();
    await dlg.getByRole('button', { name: /Start Scramble and Delete/ }).click();

    const prog = page.getByRole('dialog', { name: 'Operation progress', exact: true });
    await prog.waitFor();
    await page.waitForTimeout(2500);
    await shot('04-progress-window');
    // Pause and resume through the progress window.
    await prog.getByRole('button', { name: 'Pause', exact: true }).click();
    await prog.getByText(/Paused by user/).waitFor({ timeout: 10_000 });
    await shot('05-paused');
    await prog.getByRole('button', { name: 'Resume', exact: true }).click();
    await page.waitForFunction(() => document.body.textContent?.includes('Done.'), undefined, { timeout: 240_000 });
    await shot('06-progress-done');
    await prog.getByRole('button', { name: 'Hide', exact: true }).click();

    await page.getByRole('tab', { name: 'Task Queue', exact: true }).click();
    await page.getByRole('grid', { name: 'Jobs', exact: true }).getByText('Scramble and Delete').first().click();
    await page.getByRole('grid', { name: 'Items in the selected job', exact: true }).getByText('c7').first().waitFor();
    await shot('07-task-queue');

    await page.getByRole('tab', { name: 'Activity Log', exact: true }).click();
    await page.getByText(/overwritten and deleted \(both verified\)/).first().waitFor();
    await shot('08-activity-log');

    await page.getByRole('tab', { name: 'Backups', exact: true }).click();
    await page.getByRole('grid', { name: 'Internal backups', exact: true }).getByText('Automatic').first().waitFor();
    await shot('09-backups');

    await page.getByRole('tab', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Processing', exact: true }).click();
    await shot('10-settings');

    await page.getByRole('tab', { name: 'YouTube', exact: true }).click();
    await page.getByRole('button', { name: 'Scan Comments', exact: true }).click();
    await page.getByText('Discovered: 180').waitFor({ timeout: 30_000 });
    const ytOps = page.locator('[role="tabpanel"] > div:not([hidden])').getByRole('radiogroup', { name: 'Operation', exact: true });
    const ops = await ytOps.getByRole('radio').count();
    assert(ops === 1, `YouTube must offer only Delete (found ${ops} operations)`);
    await shot('11-youtube-scanned');

    // X: scan posts and replies, then delete some posts only.
    await page.getByRole('tab', { name: 'X (Twitter)', exact: true }).click();
    await page.getByRole('button', { name: 'Scan All', exact: true }).click();
    await page.getByText('Discovered: 160').waitFor({ timeout: 60_000 });
    await page.getByText('Scan complete. 160 item(s) in the local list.').waitFor();
    const xPanel = page.locator('[role="tabpanel"] > div:not([hidden])');
    const xOps = await xPanel.getByRole('radiogroup', { name: 'Operation', exact: true }).getByRole('radio').count();
    assert(xOps === 1, `X must offer only Delete (found ${xOps} operations)`);
    await xPanel.getByRole('radio', { name: 'Posts', exact: true }).check();
    await xPanel.getByText('80 of 80 posts match.').waitFor();
    await xPanel.getByLabel('Containing (comma separated):', { exact: true }).fill('lazy');
    await xPanel.getByRole('button', { name: 'Select Matching', exact: true }).click();
    const xSelected = await selectedCount(xPanel);
    await shot('11b-x-posts-selected');
    await xPanel.getByRole('button', { name: /Start Operation/ }).click();
    const xdlg = page.getByRole('dialog', { name: /Confirm Delete/ });
    await xdlg.waitFor();
    const xText = await xdlg.textContent();
    assert(/delete \d+ posts on X/.test(xText ?? ''), `X confirmation should talk about posts: ${xText}`);
    await shot('11c-x-confirm');
    await xdlg.getByRole('checkbox', { name: /cannot be undone/ }).check();
    await xdlg.getByRole('button', { name: /Start Delete/ }).click();
    await waitForJobEnd(xPanel, xSelected, 'X');
    await page.getByRole('dialog', { name: 'Operation progress', exact: true }).getByRole('button', { name: 'Hide', exact: true }).click();
    const xState = await page.evaluate(() => {
      const h = (globalThis as unknown as { __ss98Harness: { xa: { comments: Map<string, { post?: unknown; deleted: boolean }> } } }).__ss98Harness;
      const all = [...h.xa.comments.values()];
      return { repliesDeleted: all.filter((c) => !c.post && c.deleted).length, postsDeleted: all.filter((c) => c.post && c.deleted).length };
    });
    assert(xState.repliesDeleted === 0 && xState.postsDeleted > 0, `Only posts may be deleted on X: ${JSON.stringify(xState)}`);
    await shot('11d-x-done');

    // Bluesky: scan everything, delete replies only.
    await page.getByRole('tab', { name: 'Bluesky', exact: true }).click();
    const bPanel = page.locator('[role="tabpanel"] > div:not([hidden])');
    await bPanel.getByRole('button', { name: 'Scan All', exact: true }).click();
    await page.getByText('Discovered: 120').waitFor({ timeout: 60_000 });
    await page.getByText('Scan complete. 120 item(s) in the local list.').waitFor();
    await bPanel.getByRole('radio', { name: 'Comments (replies)', exact: true }).check();
    await bPanel.getByText('80 of 80 comments (replies) match.').waitFor();
    await bPanel.getByLabel('Containing (comma separated):', { exact: true }).fill('floppy');
    await bPanel.getByRole('button', { name: 'Select Matching', exact: true }).click();
    const bSelected = await selectedCount(bPanel);
    await shot('11e-bluesky-replies-selected');
    await bPanel.getByRole('button', { name: /Start Operation/ }).click();
    const bdlg = page.getByRole('dialog', { name: /Confirm Delete/ });
    await bdlg.waitFor();
    const bText = await bdlg.textContent();
    assert(/delete \d+ comments on Bluesky/.test(bText ?? '') && /@fixture\.bsky\.social/.test(bText ?? ''), `Bluesky confirmation should name replies and the account: ${bText}`);
    await bdlg.getByRole('checkbox', { name: /cannot be undone/ }).check();
    await bdlg.getByRole('button', { name: /Start Delete/ }).click();
    // Row statuses must update while the job runs, not only when it ends.
    await page.waitForFunction(
      (total: number) => {
        const done = statusCells('Bluesky').filter((t) => t === 'Done').length;
        const summary = document.querySelector('[aria-label="Bluesky summary"]')?.textContent ?? '';
        const processed = Number((summary.match(/Processed: ([\d,]+)/)?.[1] ?? '0').replace(/\D/g, ''));
        return done >= 3 && processed < total;
      },
      bSelected,
      { timeout: 60_000 },
    );
    await waitForJobEnd(bPanel, bSelected, 'Bluesky');
    await page.getByRole('dialog', { name: 'Operation progress', exact: true }).getByRole('button', { name: 'Hide', exact: true }).click();
    const bState = await page.evaluate(() => {
      const h = (globalThis as unknown as { __ss98Harness: { bs: { comments: Map<string, { post?: unknown; deleted: boolean }> } } }).__ss98Harness;
      const all = [...h.bs.comments.values()];
      return { postsDeleted: all.filter((c) => c.post && c.deleted).length, repliesDeleted: all.filter((c) => !c.post && c.deleted).length };
    });
    assert(bState.postsDeleted === 0 && bState.repliesDeleted > 0, `Only replies may be deleted on Bluesky: ${JSON.stringify(bState)}`);
    await shot('11f-bluesky-done');

    // File menu + About dialog
    await page.getByRole('menuitem', { name: 'Help', exact: true }).click();
    await shot('12-help-menu');
    await page.getByRole('menuitem', { name: /About Social Scrubber 98/ }).click();
    await page.getByRole('dialog', { name: /About Social Scrubber 98/ }).waitFor();
    await shot('13-about');
    await page.keyboard.press('Escape');

    // High contrast theme via View menu.
    await page.getByRole('menuitem', { name: 'View', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: 'High Contrast', exact: true }).click();
    await page.waitForTimeout(400);
    await shot('14-high-contrast');
    await page.getByRole('menuitem', { name: 'View', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: 'High Contrast', exact: true }).click();

    // HTML archive export (generated by the core exporter) rendered offline.
    const html = await page.evaluate(async () => {
      const h = (globalThis as unknown as { __ss98Harness: { svc: { exportItems(p: string, ids: null, f: string): Promise<{ content: string }> } } }).__ss98Harness;
      return (await h.svc.exportItems('youtube', null, 'html')).content;
    });
    const archivePath = join(OUT, 'archive-sample.html');
    writeFileSync(archivePath, html);
    const ap = await ctx.newPage();
    ap.on('pageerror', (e: Error) => errors.push(`archive pageerror: ${e.message}`));
    await ap.goto(`file://${archivePath}`);
    await ap.getByLabel('Search').fill('fox');
    await ap.waitForTimeout(200);
    await ap.screenshot({ path: join(OUT, '15-html-archive.png') });

    // Popup with a running fixture job.
    const pp = await ctx.newPage();
    pp.on('pageerror', (e: Error) => errors.push(`popup pageerror: ${e.message}`));
    await pp.setViewportSize({ width: 360, height: 420 });
    await pp.goto(`${base}popup.html?running=1`);
    await pp.getByText(/Scramble and Delete on Reddit/).waitFor({ timeout: 30_000 });
    await pp.waitForTimeout(1200);
    await pp.screenshot({ path: join(OUT, '16-popup-running.png'), fullPage: true });

    assert(errors.length === 0, `Browser errors:\n${errors.join('\n')}`);
    console.log(`UI E2E passed. Screenshots in ${OUT}`);
  } catch (e) {
    for (const [i, p] of browser.contexts().flatMap((c: { pages(): unknown[] }) => c.pages()).entries()) {
      await (p as { screenshot(o: object): Promise<unknown> }).screenshot({ path: join(OUT, `failure-${i}.png`) }).catch(() => undefined);
    }
    if (errors.length) console.error(errors.join('\n'));
    throw e;
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
