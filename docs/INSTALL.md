# Installing Social Scrubber 98

## Unsigned development build vs signed distribution

| | Unsigned development build | Signed distribution package |
| --- | --- | --- |
| Produced by | `pnpm build` / `pnpm package` (this repo) | Mozilla, after you submit the package to addons.mozilla.org (AMO) |
| File | `apps/firefox-extension/dist/` or `artifacts/social-scrubber-98-<version>-firefox-unsigned.zip` | `.xpi` downloaded from AMO (listed or self-distributed "unlisted") |
| Install in release Firefox | Only temporarily via `about:debugging` (removed on restart) | Permanently, like any add-on |
| Automatic updates | No | Yes (AMO, or your own `update_url` for unlisted) |
| Intended for | Development and testing | End users |

Release and Beta Firefox **require** a Mozilla signature for permanent installs. Do not distribute the unsigned ZIP to end users.

## 1. Temporary installation (development)

```sh
pnpm install
pnpm build
```

1. Open `about:debugging#/runtime/this-firefox`.
2. **Load Temporary Add-on…** → select `apps/firefox-extension/dist/manifest.json`. Selecting the unsigned ZIP also works.
3. The toolbar shows the Social Scrubber 98 icon. Pin it via the Extensions (puzzle) menu if needed.
4. After rebuilding, click **Reload** on the add-on's card in `about:debugging`.

Notes:

- Firefox 127 and newer show the MV3 host permissions at install. If access to `reddit.com` or `myactivity.google.com` was not granted, the platform tab shows **Grant Access…**.
- Temporary add-ons keep their IndexedDB data only while their internal UUID stays the same. Reloading keeps it. Removing and re-adding may not.
- Firefox Developer Edition and Nightly can install unsigned XPIs permanently if `xpinstall.signatures.required` is set to `false` in `about:config`. This is for development only.

## 2. Signed, persistent installation

1. Choose a permanent add-on ID: replace `social-scrubber-98@example.invalid` in `apps/firefox-extension/manifest.json` with an ID you control, for example `social-scrubber-98@yourdomain.com`. The ID must never change after the first submission.
2. `pnpm package` produces:
   - `artifacts/social-scrubber-98-<version>-firefox-unsigned.zip`: the add-on to submit.
   - `artifacts/social-scrubber-98-<version>-source.zip`: source code for reviewers (required because the code is bundled).
3. Submit at <https://addons.mozilla.org/developers/>:
   - **Unlisted** (self-distribution): Mozilla signs it automatically after validation. You download the signed `.xpi` and host it yourself.
   - **Listed** (public on AMO): automated plus human review. Include the source ZIP and the build instructions (`pnpm install && pnpm build`, Node 22.18+, pnpm 10).
   - The command-line alternative is `npx web-ext sign --channel=unlisted --source-dir apps/firefox-extension/dist` with AMO API credentials.
4. The data-collection declaration (`data_collection_permissions: none`) is already in the manifest, as required for new extensions since November 2025.

Before a public release, work through the release blockers in [COMPLIANCE.md](COMPLIANCE.md). The platform integrations have not yet been verified on live accounts or reviewed against platform terms.

## Supported environment

- Firefox desktop 140 or newer (Windows, macOS, Linux).
- Firefox for Android is **not supported**: the YouTube integration needs a separate visible window, and the Control Panel is designed for desktop screens.
