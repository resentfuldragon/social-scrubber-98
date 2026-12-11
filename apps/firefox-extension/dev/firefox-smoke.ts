/**
 * Test in a real Firefox: installs the packaged add-on as a temporary
 * extension, opens the Control Panel, popup and settings pages, then runs a
 * complete Bluesky job (sign-in check, scan, delete replies, verify) against
 * a stand-in Bluesky served from this machine (dev/fake-bluesky-server.ts).
 * Fails on any error or warning logged by extension code (background included).
 *
 * It never contacts YouTube, Reddit, X or the real Bluesky and needs no accounts.
 * The stand-in listens on port 443 (run as root, or allow unprivileged ports:
 * `sudo sysctl -w net.ipv4.ip_unprivileged_port_start=443`).
 *
 *   pnpm package
 *   FIREFOX_BIN=/path/to/firefox GECKODRIVER=/path/to/geckodriver pnpm test:firefox
 *
 * Both variables are optional when firefox and geckodriver are on PATH.
 * Screenshots go to apps/firefox-extension/dev/screenshots/firefox-*.png.
 */
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Builder, By, until, type WebDriver, type WebElement } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';
import { FAKE_BLUESKY_HOSTS, startFakeBluesky } from './fake-bluesky-server.ts';
import { ME } from '../../../packages/platform-bluesky/tests/fake-bluesky.ts';

const DIR = import.meta.dirname;
const APP = join(DIR, '..');
const REPO = join(APP, '..', '..');
const OUT = join(DIR, 'screenshots');
const manifest = JSON.parse(readFileSync(join(APP, 'manifest.json'), 'utf8')) as { version: string; browser_specific_settings: { gecko: { id: string } } };
const ZIP = join(REPO, 'artifacts', `social-scrubber-98-${manifest.version}-firefox-unsigned.zip`);
const ADDON_ID = manifest.browser_specific_settings.gecko.id;
const UUID = '5c5e98a0-98a0-4d98-a098-5c5e98a098a0';
const BASE = `moz-extension://${UUID}`;
const PLATFORMS = ['YouTube', 'Reddit', 'X (Twitter)', 'Bluesky'];
const consoleLog = join(OUT, 'firefox-console.log');
const PROBE = 'ss98-smoke-console-probe';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Firefox smoke test failed: ${msg}`);
}

async function shot(driver: WebDriver, name: string): Promise<void> {
  writeFileSync(join(OUT, `firefox-${name}.png`), await driver.takeScreenshot(), 'base64');
}

async function text(driver: WebDriver): Promise<string> {
  return (await driver.executeScript('return document.body.innerText')) as string;
}

async function waitForText(driver: WebDriver, needle: string | RegExp, timeoutMs = 15_000): Promise<void> {
  try {
    await driver.wait(async () => {
      const t = await text(driver);
      return typeof needle === 'string' ? t.includes(needle) : needle.test(t);
    }, timeoutMs);
  } catch {
    throw new Error(`Timed out waiting for ${String(needle)} on ${await driver.getCurrentUrl()}. Page text:\n${(await text(driver)).slice(0, 1500)}`);
  }
}

/** Click the visible element with this role whose text is `name` (menu items may add a shortcut after it). */
async function clickByText(driver: WebDriver, role: string, name: string): Promise<void> {
  // Buttons are looked up in the topmost dialog when one is open.
  const dialogs: WebElement[] = [];
  if (role === 'button') for (const d of await driver.findElements(By.css('[role="dialog"], [role="alertdialog"]'))) if (await d.isDisplayed()) dialogs.push(d);
  const scope = dialogs.length ? dialogs[dialogs.length - 1]! : driver;
  const els = await scope.findElements(By.css(role === 'button' ? 'button, [role="button"]' : `[role="${role}"]`));
  for (const el of els) {
    const t = (await el.getText()).replace(/\s+/g, ' ').trim();
    if ((t === name || t.startsWith(`${name} `)) && (await el.isDisplayed())) return el.click();
  }
  throw new Error(`No visible ${role} named "${name}"`);
}

/** Tick the radio button or checkbox whose label text starts with `label` (in the topmost dialog, if any). */
async function check(driver: WebDriver, label: string): Promise<void> {
  const ok = (await driver.executeScript(
    `const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"]');
     const scope = dialogs.length ? dialogs[dialogs.length - 1] : document;
     const l = [...scope.querySelectorAll('label')].find((x) => x.offsetParent !== null && x.textContent.trim().startsWith(arguments[0]));
     const input = l && (l.control || l.querySelector('input'));
     if (!input) return false;
     input.click();
     return input.checked;`,
    label,
  )) as boolean;
  assert(ok, `could not tick "${label}"`);
}

/** A number from the Bluesky tab's summary bar ("Processed", "Successful", …). */
async function stat(driver: WebDriver, name: string): Promise<number> {
  const t = (await driver.executeScript(`return document.querySelector('[aria-label="Bluesky summary"]')?.innerText ?? ''`)) as string;
  return Number(new RegExp(`${name}:\\s*([\\d,]+)`).exec(t)?.[1]?.replace(/,/g, '') ?? NaN);
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const bsky = await startFakeBluesky({ posts: 12 });
  const replies = bsky.net.posts.filter((p) => p.replyTo).map((p) => p.rkey);
  const options = new firefox.Options()
    .addArguments('-headless')
    // The stand-in Bluesky: these hosts resolve to this machine, directly (no proxy, no DNS-over-HTTPS),
    // and this WebDriver session accepts its self-signed certificate.
    .setPreference('network.dns.localDomains', FAKE_BLUESKY_HOSTS.join(','))
    .setPreference('network.proxy.type', 0)
    .setPreference('network.trr.mode', 5)
    .setPreference('extensions.webextensions.uuids', JSON.stringify({ [ADDON_ID]: UUID }))
    // Mirror the browser console (background and extension pages) to stdout, captured below.
    .setPreference('devtools.console.stdout.chrome', true)
    .setPreference('devtools.console.stdout.content', true)
    // No remote settings, experiments, studies, telemetry or update traffic during the test.
    .setPreference('services.settings.server', 'data:,')
    .setPreference('app.update.disabledForTesting', true)
    .setPreference('messaging-system.rsexperimentloader.enabled', false)
    .setPreference('app.normandy.enabled', false)
    .setPreference('app.shield.optoutstudies.enabled', false)
    .setPreference('datareporting.policy.dataSubmissionEnabled', false)
    .setPreference('toolkit.telemetry.reportingpolicy.firstRun', false);
  options.setAcceptInsecureCerts(true);
  if (process.env.FIREFOX_BIN) options.setBinary(process.env.FIREFOX_BIN);
  // Firefox treats moz-extension pages as privileged; geckodriver must be allowed to drive them.
  // geckodriver passes Firefox's stdout/stderr (and so the mirrored console) through to this file.
  const logFd = openSync(consoleLog, 'w');
  const service = new firefox.ServiceBuilder(process.env.GECKODRIVER).addArguments('--allow-system-access').setStdio(['ignore', logFd, logFd]);
  const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options).setFirefoxService(service).build();

  try {
    const caps = await driver.getCapabilities();
    console.log(`Firefox ${caps.getBrowserVersion()} — installing ${ZIP}`);
    const id = await (driver as unknown as { installAddon(path: string, temporary: boolean): Promise<string> }).installAddon(ZIP, true);
    assert(id === ADDON_ID, `installed add-on id ${id} !== ${ADDON_ID}`);

    // On install the background opens the Control Panel with the welcome dialog in a new tab.
    await driver.wait(async () => (await driver.getAllWindowHandles()).length > 1, 15_000, 'The background did not open the welcome tab on install');
    const handles = await driver.getAllWindowHandles();
    await driver.switchTo().window(handles[handles.length - 1]!);
    await driver.wait(async () => (await driver.getCurrentUrl()).startsWith(`${BASE}/dashboard/`), 15_000);
    await driver.wait(until.titleContains('Social Scrubber 98'), 15_000);
    await waitForText(driver, 'Thanks for installing Social Scrubber 98.');
    await shot(driver, '01-welcome');
    await driver.manage().window().setRect({ width: 1280, height: 880 });
    await clickByText(driver, 'button', 'OK');
    // Prove the console capture works (logged and uncaught errors), so "no errors" below means something.
    await driver.executeScript(`console.error('${PROBE}'); setTimeout(() => { throw new Error('${PROBE}-uncaught'); }, 0);`);
    // …and from the background script.
    await driver.executeAsyncScript(`const done = arguments[arguments.length - 1];
      browser.runtime.getBackgroundPage().then((bg) => { bg.console.error('${PROBE}-background'); done(true); }, (e) => done(String(e)));`);

    // Control Panel: every platform tab shows the permission state reported by the background.
    for (const name of PLATFORMS) {
      await clickByText(driver, 'tab', name);
      // The background reports each platform's state: Firefox 127+ grants host permissions at
      // install (the user can revoke them in about:addons, which brings up "Grant Access…").
      await waitForText(driver, /Sign-in not checked yet|Firefox has not granted Social Scrubber 98 access to/);
    }
    await shot(driver, '02-bluesky-tab');
    for (const name of ['Task Queue', 'Backups', 'Activity Log', 'Settings']) await clickByText(driver, 'tab', name);
    await shot(driver, '03-settings-tab');
    await clickByText(driver, 'menuitem', 'Help');
    await clickByText(driver, 'menuitem', 'About Social Scrubber 98');
    await waitForText(driver, `Version ${manifest.version}`);
    await waitForText(driver, 'Free and open source (MIT licence)');
    await shot(driver, '04-about');
    await clickByText(driver, 'button', 'OK');

    // Popup and options pages.
    await driver.get(`${BASE}/popup/index.html`);
    await waitForText(driver, `Version ${manifest.version}`);
    for (const name of ['YouTube', 'Reddit', 'X', 'Bluesky']) await waitForText(driver, name);
    await shot(driver, '05-popup');
    await driver.get(`${BASE}/settings/index.html`);
    await waitForText(driver, 'Social Scrubber 98 Properties');
    await shot(driver, '06-options-page');

    // Reloading the dashboard must reconnect to the (event-page) background without errors.
    await driver.get(`${BASE}/dashboard/index.html#bluesky`);
    await waitForText(driver, /Sign-in not checked yet|Firefox has not granted Social Scrubber 98 access to bsky\.app/);

    // Bluesky, end to end in Firefox: a bsky.app worker window, the injected page agent,
    // AT Protocol reads from the background, deletion clicks and repository verification.
    await clickByText(driver, 'button', 'Check Sign-in');
    await waitForText(driver, `Signed in as @${ME.handle}`, 30_000);
    await check(driver, 'Comments (replies)');
    await clickByText(driver, 'button', 'Scan Comments');
    await waitForText(driver, /Scan complete\. \d+ item\(s\) in the local list\./, 60_000);
    await waitForText(driver, `${replies.length} of ${replies.length} comments (replies) match.`);
    await clickByText(driver, 'button', 'Select All');
    await shot(driver, '07-bluesky-scanned');
    await clickByText(driver, 'button', 'Start Operation…');
    await waitForText(driver, new RegExp(`delete ${replies.length} comments on Bluesky`));
    await check(driver, 'I understand');
    await clickByText(driver, 'button', 'Start Delete');
    await driver.wait(async () => (await stat(driver, 'Processed')) === replies.length, 180_000, 'The Bluesky job did not finish');
    await waitForText(driver, 'Done.', 30_000);
    // Every row's status is refreshed when the job ends.
    await driver.wait(
      async () => (await driver.executeScript(`const p = document.querySelector('[aria-label="Bluesky summary"]').parentElement; return [...p.querySelectorAll('[role="gridcell"]')].filter((c) => c.textContent.trim() === 'Done').length`)) === replies.length,
      10_000,
      'Rows did not all show Done after the job',
    );
    await shot(driver, '08-bluesky-done');
    assert((await stat(driver, 'Successful')) === replies.length, `expected ${replies.length} successful deletions, got ${await stat(driver, 'Successful')}`);
    assert((await stat(driver, 'Failed')) === 0, 'some deletions failed');
  } finally {
    await driver.quit();
    closeSync(logFd);
    await bsky.close();
  }

  // What the stand-in Bluesky saw: exactly the replies were deleted, each from its own post page.
  const deleted = bsky.net.posts.filter((p) => p.deleted).map((p) => p.rkey).sort();
  assert(JSON.stringify(deleted) === JSON.stringify([...replies].sort()), `deleted ${JSON.stringify(deleted)}, expected the replies ${JSON.stringify(replies)}`);
  for (const rkey of replies) assert(bsky.pages.includes(`/profile/${ME.did}/post/${rkey}`), `post page for ${rkey} was never opened`);
  console.log(`Bluesky job: ${deleted.length} replies deleted and verified; ${bsky.net.posts.length - deleted.length} posts untouched.`);

  const logLines = readFileSync(consoleLog, 'utf8').split('\n');
  assert(logLines.some((l) => l.includes(PROBE) && !l.includes('uncaught')), `console capture is not working (probe not found in ${consoleLog})`);
  assert(logLines.some((l) => l.includes(`${PROBE}-uncaught`)), `uncaught errors are not captured (probe not found in ${consoleLog})`);
  assert(logLines.some((l) => l.includes(`${PROBE}-background`)), `background console is not captured (probe not found in ${consoleLog})`);
  // Only extension pages and about:blank run in this profile, so every error or warning counts,
  // except Firefox's own start-up noise (its internal modules, remote settings, graphics).
  const FIREFOX_INTERNAL = /resource:\/\/|chrome:\/\/|moz-src:\/\/|RSLoader|Remote Settings|unrecognized command line flag|nsIFaviconService|\[GFX|RenderCompositor|^console\.error: "Experiment .* has unknown featureId/;
  const errors = logLines.filter((l) => /^(console\.(error|warn)|JavaScript (error|warning))|uncaught|content.security.policy/i.test(l) && !l.includes(PROBE) && !FIREFOX_INTERNAL.test(l));
  console.log(`Console lines: ${logLines.length}; extension errors or warnings: ${errors.length} (full log: ${consoleLog})`);
  for (const e of errors) console.log(`  ${e}`);
  assert(errors.length === 0, 'errors were logged by the extension');
  console.log('Firefox smoke test passed.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
