# Installing Social Scrubber 98

Social Scrubber 98 runs in **Firefox 140 or newer on desktop** (Windows, macOS, Linux). Firefox for Android is not supported: the extension opens separate windows, which Android does not have.

## Install (everyone)

1. Open the [latest release](https://github.com/resentfuldragon/social-scrubber-98/releases/latest).
2. Click `social-scrubber-98-<version>.xpi`. Firefox asks whether to add **Social Scrubber 98**. Click **Add**.
   - Firefox lists the sites the add-on may use: `old.reddit.com`, `www.reddit.com`, `myactivity.google.com`, `x.com` and `bsky.app`. It only acts on them when you start a scan or an operation.
3. Pin the toolbar icon (a monitor with an eraser) from the Extensions (puzzle piece) menu, click it, and choose **Open Control Panel**.

The release file is signed by Mozilla, so it installs permanently like any other add-on. It does not update itself; check the Releases page for new versions. Once the add-on is listed on addons.mozilla.org, installing from there gives automatic updates.

### First run

1. Sign in to YouTube (Google), Reddit, X and/or Bluesky in Firefox as you normally would.
2. In the Control Panel, open a platform tab and click **Check Sign-in**.
3. Choose a **Target** (posts, comments or both, where the platform has both) and **Scan**.
4. Filter, select, **Export Backup…**, then **Start Operation…**.

Start with a few items and look at the result on the site before running large jobs. Deletions cannot be undone.

If a platform tab shows **Grant Access…**, Firefox has not allowed the add-on on that site (for example because access was turned off in `about:addons` › Social Scrubber 98 › Permissions). Click it and accept Firefox's prompt.

### Uninstall

`about:addons` › Social Scrubber 98 › **Remove**. Firefox deletes the add-on's local data (scanned lists, logs, settings). Backups you exported are ordinary files and stay where you saved them. To clear data without uninstalling, use Settings › Privacy in the Control Panel.

## Try a build temporarily (testing)

For testing a build that is not signed yet, for example one you built yourself:

```sh
pnpm install
pnpm package          # → apps/firefox-extension/dist/ and artifacts/…-firefox-unsigned.zip
```

1. Open `about:debugging#/runtime/this-firefox`.
2. **Load Temporary Add-on…** and choose `apps/firefox-extension/dist/manifest.json` (or the unsigned ZIP).
3. After rebuilding, click **Reload** on the add-on's card.

A temporary add-on is removed when Firefox restarts, and its data goes with it. Firefox Developer Edition and Nightly can also install the unsigned ZIP permanently when `xpinstall.signatures.required` is `false` in `about:config`.

## Publish a release (maintainer)

Release and Beta Firefox only install add-ons signed by Mozilla. There are two ways to get a signature, and both use the same add-on ID (`social-scrubber-98@resentfuldragon.github.io`, which must never change).

### A. Signed `.xpi` on GitHub Releases (self-distribution)

One-time setup:

1. Sign in at <https://addons.mozilla.org/developers/> and create API credentials at <https://addons.mozilla.org/developers/addon/api/key/>.
2. In the GitHub repository: **Settings › Secrets and variables › Actions › New repository secret**. Add `AMO_JWT_ISSUER` (the "JWT issuer", like `user:12345:67`) and `AMO_JWT_SECRET` (the "JWT secret").

For each release:

1. Set the new version in `apps/firefox-extension/manifest.json` and `package.json` (e.g. `0.1.1`), commit and push.
2. Tag it: `git tag v0.1.1 && git push origin v0.1.1`.
3. The **Release** workflow tests and builds the add-on, has Mozilla sign it on the "unlisted" channel, and publishes a GitHub Release with the signed `.xpi`, the unsigned ZIP and the source ZIP.

Without the secrets, the workflow still publishes a release, with the unsigned ZIP only (for temporary installs).

To sign from your own computer instead: `pnpm package`, then `WEB_EXT_API_KEY=… WEB_EXT_API_SECRET=… pnpm sign`. The signed file lands in `artifacts/signed/`.

### B. Public listing on addons.mozilla.org

Submit `artifacts/social-scrubber-98-<version>-firefox-unsigned.zip` and the source ZIP through the Developer Hub ("Submit a New Add-on" › "On this site"). [AMO-LISTING.md](AMO-LISTING.md) has the listing text, privacy policy, permission explanations and reviewer notes to paste. Listed versions go through Mozilla's review and then update automatically for users.

A version number can be used only once on AMO across both channels, so bump the version for every upload.

## Builds at a glance

| | Unsigned build | Signed build |
| --- | --- | --- |
| Made by | `pnpm package` | Mozilla (via `pnpm sign`, the Release workflow, or an AMO listing) |
| File | `artifacts/…-firefox-unsigned.zip` | `.xpi` |
| Release Firefox | Temporary only (`about:debugging`) | Permanent |
| Updates | Manual | Manual (GitHub Releases) or automatic (AMO listing) |
