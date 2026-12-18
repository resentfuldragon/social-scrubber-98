# Social Scrubber 98

A privacy-focused, local-first **digital footprint maintenance utility** that looks like a desktop utility from 1998, and manages your **YouTube**, **Reddit**, **X (Twitter)** and **Bluesky** activity in 2026.

- **YouTube:** scan your comment history and delete comments and replies, with verification.
- **Reddit:** target your **comments**, your **posts**, or both. Then **Delete**, **Scramble** (overwrite with random safe-for-work words such as "maple chair read forest ocean", or your own text, followed by "Scrambled by Social Scrubber 98"; text posts only for posts), or **Scramble and Delete**. Each overwrite and each deletion is verified independently.
- **X (Twitter):** target your **posts**, your **comments (replies)**, or both, and **delete** them. Each deletion is verified by reloading the post's page. There is no scrambling on X.
- **Bluesky:** target your **posts**, your **comments (replies)**, or both, and **delete** them. Your complete history is read through the official AT Protocol API, and every deletion is confirmed against your repository.
- **Backups:** export your original posts and comments to JSON, CSV or a searchable offline HTML archive before changing anything.
- **Safety:** an explicit confirmation step, the signed-in account re-checked before every item, pause/resume/stop, persistent queues that ask before resuming after a restart, and a full activity log.
- **Privacy:** no account, no server, no telemetry. Your cookies and tokens are never read or stored.

![Control Panel](docs/screenshots/01-reddit-scanned.png)

> Deleting or overwriting posts and comments does **not** guarantee removal from third-party archives, backups, search caches, screenshots, quoted replies or moderation records. Export a backup first and start with a few items.

---

## Install

Requires **Firefox 140 or newer on desktop** (Windows, macOS, Linux).

1. Download `social-scrubber-98-<version>.xpi` from the [latest release](https://github.com/resentfuldragon/social-scrubber-98/releases/latest).
2. Open it in Firefox and click **Add**.
3. Click the toolbar icon (a monitor with an eraser) and choose **Open Control Panel**.

The release file is signed by Mozilla. [docs/INSTALL.md](docs/INSTALL.md) covers first-run steps, uninstalling, trying an unsigned build temporarily, and publishing new releases.

### Build from source

Requirements: Node.js 22.18 or newer and pnpm 10 (`corepack enable`).

```sh
pnpm install
pnpm package          # → apps/firefox-extension/dist/ and artifacts/*.zip
```

Then load `apps/firefox-extension/dist/manifest.json` from `about:debugging#/runtime/this-firefox` › **Load Temporary Add-on…**.

## Using it

1. Sign in to YouTube (Google), Reddit, X and/or Bluesky in Firefox as you normally would.
2. Choose the **Target** (Reddit, X and Bluesky: comments, posts, or both), then **Scan**. Social Scrubber 98 opens the platform in a worker tab (Reddit) or a separate window (YouTube, X and Bluesky need a visible page), then builds a local list.
3. **Filter and select.** Use keywords, date ranges, status, subreddit, score, length, video or type. Right-click an item to exclude it, or its subreddit, permanently.
4. **Export Backup…** to keep your own copy: an HTML archive, JSON or CSV.
5. Choose an operation and click **Start Operation…**. Review the confirmation (account, count, backup status, irreversibility), tick the acknowledgement, and start.
6. Watch the progress window. Pause, Resume or Stop at any time. Failures, rate-limit waits and anything needing your attention show up in the **Task Queue** and **Activity Log**.

## Screenshots

The screenshots show sample data, not a real account.

| | |
| --- | --- |
| ![Confirmation dialog](docs/screenshots/03-confirm-dialog.png) Confirmation before a destructive operation | ![Progress window](docs/screenshots/04-progress-window.png) File-operation style progress window |
| ![Task Queue](docs/screenshots/07-task-queue.png) Task Queue with per-stage status | ![Activity Log](docs/screenshots/08-activity-log.png) Activity Log |
| ![YouTube tab](docs/screenshots/11-youtube-scanned.png) YouTube (delete only) | ![X confirmation](docs/screenshots/11c-x-confirm.png) X: deleting posts only |
| ![Reddit posts](docs/screenshots/01b-reddit-posts.png) Reddit with the Posts target | ![Bluesky](docs/screenshots/11e-bluesky-replies-selected.png) Bluesky: selecting replies |
| ![High contrast](docs/screenshots/14-high-contrast.png) High Contrast Black theme | |
| ![HTML archive](docs/screenshots/15-html-archive.png) Offline HTML backup archive | ![Popup](docs/screenshots/16-popup-running.png) Toolbar popup during a job |

## Repository layout

```
apps/firefox-extension/   Firefox MV3 extension (background, content agents, popup, Control Panel, settings)
packages/shared-types/    Data model, errors, adapter contract, capability types
packages/core/            Bulk engine, queue, filters, backups/exporters, logger, ScrubberService
packages/storage/         Storage interfaces + IndexedDB / in-memory / browser.storage implementations
packages/browser-bridge/  Port RPC and the PageSession abstraction (browser interaction)
packages/platform-youtube YouTube descriptor, My Activity page agent, adapter
packages/platform-reddit  Reddit descriptor, page agent, adapter (comments and posts)
packages/platform-x       X descriptor, x.com page agent, adapter (posts and replies)
packages/platform-bluesky Bluesky descriptor, AT Protocol read client, bsky.app page agent, adapter
packages/ui-retro/        Retro component library (CSS, components, original pixel-art icons)
packages/entitlements/    Feature entitlement interface (everything unlocked)
docs/                     Architecture, integration research, compliance, install, roadmap…
scripts/                  Icon generator
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for how the pieces fit together.

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm build` | Build the extension into `apps/firefox-extension/dist/` |
| `pnpm package` | Build, then write `artifacts/…-firefox-unsigned.zip` and `artifacts/…-source.zip` |
| `pnpm lint:addon` | Mozilla's add-on linter (via web-ext) on the build |
| `pnpm sign` | Have Mozilla sign the build (needs AMO API credentials; see [docs/INSTALL.md](docs/INSTALL.md)) |
| `pnpm test` | Unit and integration tests (Vitest) |
| `pnpm typecheck` | TypeScript across all packages |
| `pnpm test:firefox` | Installs the packaged add-on in real Firefox, checks every page, and runs a full Bluesky job against a local stand-in service |
| `pnpm test:ui` | End-to-end UI run in Chromium against the development harness (fixture data) |
| `pnpm screenshots` | Same as above at 2x resolution |
| `pnpm dev:harness` | Serve the Control Panel with fixture data at http://127.0.0.1:5198/dashboard.html |
| `pnpm icons` | Regenerate PNG icons from the pixel-art source |
| `pnpm check` | Typecheck, test, build and lint |

More in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). Continuous integration runs the type check, the tests, the build, Mozilla's linter and the real-Firefox test on every push; pushing a `v*` tag publishes a signed release.

## Documentation

- [PRIVACY.md](PRIVACY.md): what is stored, where, and what is never collected
- [ARCHITECTURE.md](ARCHITECTURE.md): layers, engine, adapters, storage, security model
- [docs/INSTALL.md](docs/INSTALL.md): installing, first run, temporary builds, publishing releases
- [docs/AMO-LISTING.md](docs/AMO-LISTING.md): addons.mozilla.org listing text, privacy policy and reviewer notes
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md): setup, scripts, harness, testing
- [docs/TESTING.md](docs/TESTING.md): test matrix, the real-Firefox test, and the real-account checklist
- [docs/PLATFORM-INTEGRATION.md](docs/PLATFORM-INTEGRATION.md): research, chosen integration methods, verification
- [docs/COMPLIANCE.md](docs/COMPLIANCE.md): platform terms, marketplace policy, licences, open items
- [docs/ADDING-A-PLATFORM.md](docs/ADDING-A-PLATFORM.md): how to add another platform (Facebook, Threads, Mastodon, …)
- [docs/DESKTOP-MIGRATION.md](docs/DESKTOP-MIGRATION.md): Chromium, Electron desktop and hybrid Native Messaging plan
- [docs/PROGRESS.md](docs/PROGRESS.md): status, acceptance criteria, design decisions
- [docs/ROADMAP.md](docs/ROADMAP.md): long-term product roadmap

## Licence

[MIT](LICENSE). YouTube, Reddit, X and Bluesky are trademarks of their respective owners. This project is not affiliated with or endorsed by them.
