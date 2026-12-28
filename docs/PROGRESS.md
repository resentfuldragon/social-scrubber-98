# Project status

_Last updated: 2026-12-28. Version 0.1.1._

## Stages

| Stage | Status | Notes |
| --- | --- | --- |
| 1 — Project foundation | Done | pnpm workspace, TypeScript, Vite, Vitest; shared types; adapter, storage and browser interfaces; entitlements (all unlocked); retro UI library; popup; Control Panel |
| 2 — YouTube | Done | Google My Activity comment history (the Data API cannot list your own comments). Batched reload verification. |
| 3 — Reddit | Done | Signed-in session (self-service API keys closed Nov 2025). Delete / scramble / scramble-and-delete for **comments and posts** (text posts only for scrambling), verification, rate limiting. |
| 3b — X (Twitter) | Done | x.com pages (the API is pay-per-use). Posts and replies from the "Posts & replies" timeline, delete only, fresh-load verification. |
| 3c — Bluesky | Done | Reads and verification through the public AT Protocol API (complete history, exact post/reply split); deletion with Bluesky's own Delete post button in the signed-in bsky.app window. |
| 4 — Shared processing infrastructure | Done | Persistent queue, stage-level persistence, pause/resume/cancel/retry, restart recovery with confirmation, account-switch detection, progress and ETA, filters, capability registry |
| 5 — Backups and privacy | Done | JSON, CSV, offline HTML archive; retention settings; activity log; data removal; text-storage opt-out; minimal permissions |
| 6 — Visual polish | Done | Original pixel-art icons (16–128 px), bevels, segmented progress, dialogs, menus, list view with classic scrollbar, tooltips, high-contrast theme, scaling, reduced motion |
| 7 — Quality assurance | Done | 126 unit and integration tests (11 suites), a UI walkthrough in Chromium, and an end-to-end run in real Firefox 162. See [TESTING.md](TESTING.md). |
| 8 — Packaging and release | Done | `pnpm package` → add-on ZIP + source ZIP (reproducible); `web-ext lint` 0 errors / 0 warnings; `pnpm sign`; CI and tag-triggered signed releases; AMO listing material |
| 9 — Real-account test pass | In progress (maintainer) | [Real-account checklist](TESTING.md#real-account-checklist) |

## Acceptance criteria

| Criterion | Evidence |
| --- | --- |
| The Firefox extension builds, installs and runs | `pnpm package`, `web-ext lint` (0/0/0) and `pnpm test:firefox`: installed in Firefox 162; welcome tab, Control Panel, popup and options page load with no extension errors; the background reconnects after a reload |
| Interface follows the Windows 98 aesthetic | Screenshots in `docs/screenshots/` |
| YouTube comment scanning and verified deletion | Agent and adapter tests (dates, infinite scroll, confirm dialog, reload verification, dropped deletions, account checks) |
| Reddit scanning, verified deletion and overwriting | Agent and adapter tests for comments and posts (pagination, ownership, modhash, edit/delete/verify, archived items, rate limits) |
| X verified deletion of posts and replies, with targeting | Agent and adapter tests (virtualised timeline, classification, menu → delete → confirm, fresh-load verification); UI walkthrough |
| Bluesky verified deletion of posts and replies, with targeting | Client, agent and adapter tests; UI walkthrough; full job in real Firefox (sign-in, scan, delete replies, repository verification) against a local stand-in service |
| Users can target posts or comments (Reddit, X, Bluesky) | Target selector; content-type filter tests; UI walkthrough |
| Users can filter, select and preview | Filter tests; confirmation and preview dialogs in the UI walkthrough |
| Users can pause, resume and cancel tasks | Engine tests and the UI walkthrough (pause/resume through the progress window) |
| Task progress is tracked accurately | Progress computed from persisted task states; rows refresh during a job; ETA only after measured samples |
| Local backups can be exported | Exporter tests; HTML archive rendered in Chromium |
| Errors are handled safely | Error classification tests (rate limit, network, auth, account, structure, not found, edit refused, verification) |
| Account changes do not cause unintended operations | Engine pause, resume refusal, agent-side identity checks before writes |
| Shared processing logic is independent of Firefox | `packages/core` has no `browser` references and runs in Node tests |
| New platforms can be added without restructuring the core | Descriptor-driven UI and registry. See [ADDING-A-PLATFORM.md](ADDING-A-PLATFORM.md). |
| No backend service, no data collection | None exists; the manifest declares no data collection |
| Known limitations are documented | Descriptors (Help › Known Limitations), [PLATFORM-INTEGRATION.md](PLATFORM-INTEGRATION.md), [COMPLIANCE.md](COMPLIANCE.md) |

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
| AD-16 | Reddit: allow Scramble on text posts; refuse link posts before sending anything | The same endpoint edits self-text. Link and media posts have no body, so the user gets a clear failure or the "delete anyway" path. |
| AD-17 | Bluesky: read and verify with the public AT Protocol API; delete through the bsky.app page | Complete, exact and independently verifiable reads without credentials. API deletion would need a stored app password or a hosted OAuth client file. |
| AD-18 | Test the add-on in real Firefox in CI, with a local stand-in Bluesky | Exercises what unit tests cannot: installation, the event-page background, extension pages, worker windows, on-demand script injection and background requests. Uses Firefox 162 with geckodriver; no real accounts. |
| Fix (2026-12-11) | Item rows now refresh while a job runs (at most once a second), not only when it ends | Found in the Bluesky screenshot review: counters advanced but rows still said Queued. The UI end-to-end test now checks that rows update mid-job and waits for each job's own completion. |

## Next steps

1. Run the [real-account checklist](TESTING.md#real-account-checklist) on YouTube, Reddit, X and Bluesky, and adjust selectors or endpoints if a platform differs.
2. List on addons.mozilla.org ([AMO-LISTING.md](AMO-LISTING.md)). v0.1.0 is published as a signed GitHub release.
3. Import from the Reddit data export and the X archive (`tweets.js`) to reach items beyond the listing limits.
4. YouTube watch-page deletion as a fallback, if My Activity deletion turns out not to remove comments on YouTube (RB-3).
5. Bluesky: delete through atproto OAuth (needs a client-metadata file, e.g. on GitHub Pages); likes and reposts.
