# Social Scrubber 98

A privacy-focused, local-first **digital footprint maintenance utility** that looks like a desktop utility from 1998, and manages your **YouTube**, **Reddit**, **X (Twitter)** and **Bluesky** activity in 2026.

- **YouTube:** scan your comment history and delete comments and replies, with verification.
- **Reddit:** target your **comments**, your **posts**, or both. Then **Delete**, **Scramble** (overwrite with locally generated Lorem Ipsum or your own text; text posts only for posts), or **Scramble and Delete**. Each overwrite and each deletion is verified independently.
- **X (Twitter):** target your **posts**, your **comments (replies)**, or both, and **delete** them. Each deletion is verified by reloading the post's page. There is no scrambling on X.
- **Bluesky:** target your **posts**, your **comments (replies)**, or both, and **delete** them. Your complete history is read through the official AT Protocol API, and every deletion is confirmed against your repository.
- **Backups:** export your original comments to JSON, CSV or a searchable offline HTML archive before changing anything.
- **Safety:** an explicit confirmation step, the signed-in account re-checked before every comment, pause/resume/stop, persistent queues that ask before resuming after a restart, and a full activity log.
- **Privacy:** no account, no server, no telemetry. Your cookies and tokens are never read or stored.

![Control Panel (development harness, fixture data)](docs/screenshots/01-reddit-scanned.png)

> **Status: v0.1 development build, unsigned.** The shared engine, filters, backups and UI are covered by automated tests. The YouTube, Reddit, X and Bluesky integrations are tested against *simulated* versions of those sites only and **have not been run against live accounts**. See [docs/PROGRESS.md](docs/PROGRESS.md) for what is verified and what is not, and [docs/COMPLIANCE.md](docs/COMPLIANCE.md) for release blockers.

> Deleting or overwriting comments does **not** guarantee removal from third-party archives, backups, search caches, screenshots, quoted replies or moderation records.

---

## Quick start (development install in Firefox)

Requirements: Node.js 22.18 or newer, pnpm 10, Firefox 140 or newer (desktop).

```sh
pnpm install
pnpm build            # → apps/firefox-extension/dist/
```

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on…** and choose `apps/firefox-extension/dist/manifest.json`.
3. Click the toolbar icon (a monitor with an eraser) and choose **Open Control Panel**.
4. On the **YouTube**, **Reddit**, **X (Twitter)** or **Bluesky** tab, click **Grant Access…** if asked, choose a **Target** (posts, comments or both, on Reddit, X and Bluesky), then **Scan**.

A temporary add-on is removed when Firefox restarts. For a persistent, signed installation see [docs/INSTALL.md](docs/INSTALL.md).

## Using it

1. Sign in to YouTube (Google), Reddit, X and/or Bluesky in Firefox as you normally would.
2. Choose the **Target** (Reddit, X and Bluesky: comments, posts, or both), then **Scan**. Social Scrubber 98 opens the platform in a worker tab (Reddit) or a separate window (YouTube, X and Bluesky need a visible page), then builds a local list.
3. **Filter and select.** Use keywords, date ranges, status, subreddit, score, length, video or type. Right-click a comment to exclude it, or its subreddit, permanently.
4. **Export Backup…** to keep your own copy: an HTML archive, JSON or CSV.
5. Choose an operation and click **Start Operation…**. Review the confirmation (account, count, backup status, irreversibility), tick the acknowledgement, and start.
6. Watch the progress window. Pause, Resume or Stop at any time. Failures, rate-limit waits and anything needing your attention show up in the **Task Queue** and **Activity Log**.

## Screenshots

All screenshots come from the development harness with synthetic fixture data.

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
| `pnpm test` | Unit and integration tests (Vitest) |
| `pnpm typecheck` | TypeScript across all packages |
| `pnpm test:ui` | End-to-end UI run in Chromium against the development harness (fixture data) |
| `pnpm screenshots` | Same as above at 2x resolution |
| `pnpm dev:harness` | Serve the Control Panel with fixture data at http://127.0.0.1:5198/dashboard.html |
| `pnpm icons` | Regenerate PNG icons from the pixel-art source |
| `pnpm check` | Typecheck, test and build |

More in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Documentation

- [PRIVACY.md](PRIVACY.md): what is stored, where, and what is never collected
- [ARCHITECTURE.md](ARCHITECTURE.md): layers, engine, adapters, storage, security model
- [docs/INSTALL.md](docs/INSTALL.md): temporary vs signed installation, unsigned vs signed builds
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md): setup, scripts, harness, testing
- [docs/TESTING.md](docs/TESTING.md): test matrix and manual live-test plan
- [docs/PLATFORM-INTEGRATION.md](docs/PLATFORM-INTEGRATION.md): research, chosen integration methods, verification
- [docs/COMPLIANCE.md](docs/COMPLIANCE.md): platform terms, marketplace policy, licences, release blockers
- [docs/ADDING-A-PLATFORM.md](docs/ADDING-A-PLATFORM.md): how to add Facebook, Bluesky, …
- [docs/DESKTOP-MIGRATION.md](docs/DESKTOP-MIGRATION.md): Chromium, Electron desktop and hybrid Native Messaging plan
- [docs/PROGRESS.md](docs/PROGRESS.md): development progress, acceptance criteria, decisions
- [docs/ROADMAP.md](docs/ROADMAP.md): long-term product roadmap

## Licence

[MIT](LICENSE). YouTube, Reddit, X and Bluesky are trademarks of their respective owners. This project is not affiliated with or endorsed by them.
