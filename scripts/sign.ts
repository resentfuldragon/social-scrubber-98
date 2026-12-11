/**
 * Ask Mozilla (addons.mozilla.org) to sign the built add-on.
 *
 *   pnpm package
 *   WEB_EXT_API_KEY=user:123:456 WEB_EXT_API_SECRET=… pnpm sign
 *
 * The key and secret are your AMO API credentials
 * (https://addons.mozilla.org/developers/addon/api/key/). web-ext reads them
 * from the environment, so they never appear on the command line.
 *
 * Signs on the "unlisted" channel (self-distribution, e.g. GitHub Releases):
 * Mozilla validates and signs automatically and the signed .xpi lands in
 * artifacts/signed/. For a public listing on addons.mozilla.org, submit
 * through the Developer Hub instead (see docs/AMO-LISTING.md).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = join(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(join(REPO, 'apps/firefox-extension/manifest.json'), 'utf8')) as { version: string };
const source = join(REPO, 'artifacts', `social-scrubber-98-${version}-source.zip`);

for (const v of ['WEB_EXT_API_KEY', 'WEB_EXT_API_SECRET']) {
  if (!process.env[v]) {
    console.error(`${v} is not set. Create AMO API credentials at https://addons.mozilla.org/developers/addon/api/key/`);
    process.exit(1);
  }
}
if (!existsSync(source)) {
  console.error(`${source} not found. Run "pnpm package" first.`);
  process.exit(1);
}

const r = spawnSync(
  'pnpm',
  ['exec', 'web-ext', 'sign', '--channel', 'unlisted', '--source-dir', 'apps/firefox-extension/dist', '--artifacts-dir', 'artifacts/signed', '--upload-source-code', source, '--approval-timeout', '900000'],
  { cwd: REPO, stdio: 'inherit' },
);
process.exit(r.status ?? 1);
