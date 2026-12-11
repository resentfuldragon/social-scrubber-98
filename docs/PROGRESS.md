# Development progress

_Last updated: 2026-11-27 — version 0.1.0 (development build, unsigned). Updates: X (Twitter) support and Reddit posts added; Bluesky added (2026-12-11)._

## Stage status

| Stage | Status | Notes |
| --- | --- | --- |
| 1 — Project foundation | Done | pnpm workspace, TypeScript, Vite, Vitest; shared types; adapter, storage and browser interfaces; entitlements (all unlocked); retro UI library; popup; Control Panel |
| 2 — YouTube integration | Implemented; **not live-verified** | Research done (Data API cannot list your own comments). My Activity page agent + adapter with batched reload verification. Tested against a simulated page only. |
| 3 — Reddit integration | Implemented; **not live-verified** | Research done (self-service API keys closed Nov 2025). Session-based agent + adapter with delete / scramble / scramble-and-delete for **comments and posts** (text posts only for scrambling), verification, rate limiting. Tested against a simulated server only. |
| 3c — Bluesky integration | Implemented; **not live-verified** | Reads and verification through the public AT Protocol API (complete history, exact post/reply split); deletion with Bluesky's own Delete post button in the signed-in bsky.app window. Tested against a simulated network and bsky.app; markers taken from Bluesky's open-source app. |
| 3b — X (Twitter) integration | Implemented; **not live-verified** | Research done (API is pay-per-use, so not used). x.com page agent + adapter: scan posts and replies from the "Posts & replies" timeline, delete only, fresh-load verification. Tested against a simulated x.com only. |
| 4 — Shared processing infrastructure | Done | Persistent queue, stage-level persistence, pause/resume/cancel/retry, restart recovery with confirmation, account-switch detection, honest progress and ETA, filters, capability registry |
| 5 — Backups and privacy | Done | JSON, CSV, offline HTML archive; retention settings; activity log; data removal; text-storage opt-out; permissions review (minimal) |
| 6 — Visual polish | Done for v0.1 | Original pixel-art icons (16–128 px), bevels, segmented progress, dialogs, menus, list view with classic scrollbar, tooltips, high-contrast theme, scaling, reduced motion. Reviewed via screenshots (no reference images were supplied). |
| 7 — Quality assurance | Done (automated) | 119 automated tests (11 suites) plus a UI end-to-end run. See [TESTING.md](TESTING.md). Live-account testing is still outstanding. |
| 8 — Packaging and documentation | Done | `pnpm package` → unsigned add-on ZIP + source ZIP; `addons-linter` 0 errors / 0 warnings; full documentation set |

## Acceptance criteria

✅ verified by automated tests or tooling · ⚠️ implemented but not verified against live platforms · ❌ not done

| Criterion | Status | Evidence |
| --- | --- | --- |
| Firefox extension can be built and installed for development | ✅ build · ⚠️ install | `pnpm build` and `addons-linter` (0 errors, 0 warnings). Firefox itself was not available in the build environment, so loading via `about:debugging` was **not** exercised here. The background was tested against a simulated WebExtension API. |
| Interface follows the Windows 98 aesthetic | ✅ | Screenshots in `docs/screenshots/` (development harness) |
| YouTube comment scanning works through a permitted integration method | ⚠️ | Works against the simulated My Activity page. Live structure and permissibility unverified (RB-4, RB-5). |
| YouTube supports verified comment deletion | ⚠️ | Batched reload verification implemented and tested in simulation. **Open question RB-3:** does My Activity deletion remove the comment on YouTube? |
| Reddit comment scanning works through a permitted integration method | ⚠️ | Works against the simulated server. Commercial permissibility under review (RB-1). |
| Reddit supports verified deletion and overwriting | ⚠️ | Implemented with independent verification, for comments and posts. Tested in simulation only. |
| X supports verified deletion of posts and replies, with targeting | ⚠️ | Implemented; tested against the simulated x.com and in the UI end-to-end run. Live selectors and reply classification unverified (RB-9). |
| Bluesky supports verified deletion of posts and replies, with targeting | ⚠️ | Implemented; tested against the simulated network and bsky.app, and in the UI end-to-end run. Live markers unverified (RB-10). |
| Users can target posts or comments (Reddit, X, Bluesky) | ✅ | Target selector; content-type filter tests; UI end-to-end |
| Bulk operations are functional where permitted | ✅ engine · ⚠️ live | Engine and end-to-end jobs tested with fixtures and simulations |
| Users can filter and select comments | ✅ | Filter tests and the UI end-to-end run |
| Users can preview destructive operations | ✅ | Confirmation dialog with sample and preview dialog (UI end-to-end) |
| Users can pause, resume and cancel tasks | ✅ | Engine tests and UI end-to-end (pause/resume through the progress window) |
| Task progress is accurately tracked | ✅ | Progress computed from persisted task states; ETA only after measured samples |
| Local backups can be exported | ✅ | Exporter tests; HTML archive rendered in Chromium |
| Errors are handled safely | ✅ (simulated) | Error classification tests (rate limit, network, auth, account, structure, not found, edit refused, verification) |
| Account changes do not cause unintended operations | ✅ (simulated) | Engine pause, resume refusal, agent-side identity checks before writes |
| Shared processing logic remains independent of Firefox | ✅ | `packages/core` has no `browser` references and runs in Node tests |
| Future platform adapters can be added without restructuring the core | ✅ | Descriptor-driven UI and registry; fixture platform runs through the same engine. See [ADDING-A-PLATFORM.md](ADDING-A-PLATFORM.md). |
| All implemented functionality remains unlocked | ✅ | `UnlockedEntitlements` |
| No project-operated backend service is required | ✅ | None exists; manifest declares no data collection |
| Known limitations are documented | ✅ | Descriptors (shown in Help › Known Limitations), [PLATFORM-INTEGRATION.md](PLATFORM-INTEGRATION.md), [COMPLIANCE.md](COMPLIANCE.md) |

**Not verified in this build environment** (needs a person with Firefox and disposable accounts): loading the extension in Firefox; host-permission prompts; worker tab and window behaviour; content-script `fetch` cookie behaviour; every live YouTube and Reddit interaction; the background page staying alive during long waits. Use the live-test checklist in [PLATFORM-INTEGRATION.md](PLATFORM-INTEGRATION.md).

## Architectural decisions

| # | Decision | Why |
| --- | --- | --- |
| AD-1 | Use the user's own signed-in browser session through page agents, never API keys or extracted cookies | YouTube's API cannot list a user's comments, and Reddit closed self-service API keys. Keeps credentials inside the platform page. Local-first, no paid API. |
| AD-2 | Split each platform into descriptor / agent / adapter, with `PageSession` between adapter and agent | Business logic is reusable in Chromium and desktop editions; only the transport changes. Agents expose fixed operations only. |
| AD-3 | Inject agents on demand (`scripting.executeScript`) into worker tabs the extension opened; no static content scripts | No code runs on the user's normal browsing. Minimal permissions. |
| AD-4 | Every destructive stage is followed by an independent verification stage, persisted separately | The brief requires verified outcomes and per-stage status. It also enables "overwritten but not deleted" tracking. |
| AD-5 | YouTube verification is batched with a page reload | Deletions on My Activity can appear successful and then reappear; only a fresh load proves the result. |
| AD-6 | Re-verify before re-executing an interrupted destructive stage | Prevents duplicate or unintended actions after crashes. |
| AD-7 | Jobs interrupted by restart require explicit confirmation, and resume re-checks the original account | Brief requirement; prevents unattended destructive work. |
| AD-8 | Vanilla TypeScript UI, own DOM builder, no framework | Few dependencies, small reviewable bundle, and no HTML-string rendering of untrusted content. |
| AD-9 | System fonts only; original pixel-art icons | Avoids font and asset licensing risk while keeping the period look. |
| AD-10 | Unminified bundles plus a source ZIP | Easier AMO review; required source submission for bundled code. |
| AD-11 | YouTube worker in a separate visible window | Hidden tabs stop rendering, which stalls infinite scrolling. |
| AD-12 | Old Reddit as the default worker page, modern Reddit optional | Lighter page, same session cookies; the brief asks for both "where practical". |
| AD-13 | "Targets" in platform descriptors (e.g. Comments / Posts), scanned one at a time | Lets each platform offer posts and comments without engine or storage changes. The UI never processes hidden selections from another target. |
| AD-14 | X: page automation on the user's own session; delete from each post's own page; verify by reloading it | The API needs a paid plan. Deleting from the post page is deterministic, whereas the virtualised timeline recycles posts. A fresh load proves the result. |
| AD-15 | X: always scan "Posts & replies" and classify | It lists 3,200 items versus 800 on the Posts tab, and covers both targets. |
| Fix (2026-12-11) | Item rows now refresh while a job runs (at most once a second), not only when it ends | Found in the Bluesky screenshot review: counters advanced but rows still said Queued. The UI end-to-end test now checks that rows update mid-job and waits for each job's own completion. |
| AD-17 | Bluesky: read and verify with the public AT Protocol API; delete through the bsky.app page | Complete, exact and independently verifiable reads without credentials. API deletion would need a stored app password or a hosted OAuth client file. |
| AD-16 | Reddit: allow Scramble on text posts; refuse link posts before sending anything | The same endpoint edits self-text. Link and media posts have no body, so the user gets a clear failure or the "delete anyway" path. |

## Known gaps and next steps

1. Live verification (RB-3, RB-5) with disposable accounts. Then update the selectors and endpoints as needed.
2. Legal review of both integrations for commercial distribution (RB-1, RB-4).
3. Reddit data-export CSV and X archive (`tweets.js`) import to reach items beyond the listing limits.
4. Optional YouTube watch-page deletion strategy (only if RB-3 requires it).
5. Choose a permanent add-on ID (RB-6). Submit to AMO as unlisted for signed internal testing.
