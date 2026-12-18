# Development

## Setup

```sh
node --version   # 22.18 or newer (TypeScript files are run directly with native type stripping)
pnpm --version   # 10.x
pnpm install
```

## Everyday commands

```sh
pnpm typecheck     # tsc across every package and the app
pnpm test          # Vitest: unit + integration (121 tests, < 1 min)
pnpm build         # extension → apps/firefox-extension/dist
pnpm check         # typecheck, test, build and lint:addon
pnpm package       # + artifacts/*.zip (unsigned add-on + source)
pnpm lint:addon    # Mozilla's linter (web-ext lint) on the build
pnpm test:firefox  # real Firefox: install, every page, a full Bluesky job (needs Firefox + geckodriver)
pnpm sign          # Mozilla signing (needs WEB_EXT_API_KEY / WEB_EXT_API_SECRET)
pnpm dev:harness   # http://127.0.0.1:5198/dashboard.html (fixture data)
pnpm test:ui       # Chromium end-to-end run of the Control Panel against the harness
pnpm screenshots   # same at 2x, images in apps/firefox-extension/dev/screenshots/
pnpm icons         # regenerate PNG icons from packages/ui-retro/src/icons/pixel-art.ts
```

`pnpm test:ui` needs Playwright with Chromium available to Node (`require('playwright')`). It is intentionally not a project dependency.

## Development harness (fixture data)

`apps/firefox-extension/dev/` serves the **real** Control Panel and popup code. They are connected over an in-memory port to the **real** `ScrubberService`, backed by `MemoryDatabase` and `MockPlatformAdapter`s that use the real YouTube and Reddit descriptors but **synthetic comments**. Every page shows a yellow "DEVELOPMENT HARNESS — synthetic fixture data" banner. Nothing in `dev/` or `@ss98/core/testing` is included in the extension build. The build checks this, and you can confirm by searching `dist/` for "fixture".

Use the harness for UI work, screenshots and end-to-end UI checks. Use `about:debugging` with real accounts for integration work.

## Loading the real extension while developing

1. `pnpm build`
2. `about:debugging` → Load Temporary Add-on → `apps/firefox-extension/dist/manifest.json`
3. After changes: `pnpm build`, then **Reload** in `about:debugging`.
4. Inspect the background page with **Inspect** on the add-on card. Content-script agents log to the worker tab's console.

## Code conventions

- TypeScript `strict`, `noUncheckedIndexedAccess`, ES modules, explicit `.ts` import extensions.
- UI code builds DOM with `h()` from `@ss98/ui-retro`, never HTML strings. `tests/security-source.test.ts` enforces this.
- Platform-facing code throws `PlatformError` with a precise `code`. The engine's behaviour depends on it.
- Never fabricate metadata. Use `null` for unavailable values.
- Comment text never goes into logs. Reference comments by id.
- Fixtures live only in `packages/*/tests`, `packages/core/src/testing` and `apps/firefox-extension/dev`, and must be labelled as fixtures.

## Testing

See [TESTING.md](TESTING.md) for the full matrix. Quick summary:

| Suite | Location | What it covers |
| --- | --- | --- |
| Engine | `packages/core/tests/engine.test.ts` | Pause/resume, cancel, retries, rate limits, account switch, session expiry, restart recovery, duplicates, partial scramble-and-delete, batched verification and throttling |
| Service | `packages/core/tests/service.test.ts` | Empty and large histories, multi-page scans, refresh, scan cancel, account change mid-scan, previews, typed confirmation, automatic snapshots, text-storage opt-out, data removal |
| Modules | `packages/core/tests/core-modules.test.ts` | Filters, selection, random replacement words, redaction, URL allow-listing, log queries and pruning, JSON/CSV/HTML export escaping, settings clamping, registry validation |
| Storage | `packages/storage/tests` | Memory and IndexedDB collections (via fake-indexeddb), key-value stores |
| Bridge | `packages/browser-bridge/tests` | RPC values and errors, events, cancel, timeout, disconnect, allow-listed methods, agent hosting |
| Reddit | `packages/platform-reddit/tests` | Agent and adapter against a simulated Reddit: auth, pagination, 1,000-item cap, ownership, modhash handling, edit/delete/verify, archived comments, rate limits, errors, end-to-end job |
| Bluesky | `packages/platform-bluesky/tests` | AT Protocol read client and adapter against a simulated network, plus the page agent on a simulated bsky.app: identity, full scan, post/reply split, Delete post → confirm, repository verification, account mismatch, errors, end-to-end job |
| X | `packages/platform-x/tests` | Agent and adapter against a simulated x.com (jsdom): sign-in, virtualised timeline scanning, post/reply classification, More → Delete → confirm, fresh-load verification, language handling, error toasts, end-to-end job deleting posts only |
| YouTube | `packages/platform-youtube/tests` | Agent and adapter against a simulated My Activity page (jsdom): dates, parsing, infinite scroll, confirm dialog, reload verification, dropped deletions, account mismatch, changed structure, hidden window, end-to-end job |
| Firefox glue | `apps/firefox-extension/tests` | Manifest policy, background + FirefoxPageSession + agent router with a simulated `browser` API |
| Security | `tests/security-source.test.ts` | No HTML injection APIs, no eval, no remote scripts, no invisible/bidi characters |
| Real Firefox | `apps/firefox-extension/dev/firefox-smoke.ts` | Installs the packaged add-on in Firefox (geckodriver): welcome tab, Control Panel, popup, options page, then a full Bluesky job (sign-in, scan, delete, verify) against `dev/fake-bluesky-server.ts`; fails on any extension console error |
| UI end-to-end | `apps/firefox-extension/dev/ui-e2e.ts` | Real Control Panel in Chromium: scan → targets → filter → select → confirm → run → pause/resume → queue → log → backups → settings → YouTube → X (delete posts only) → Bluesky (delete replies only) → theme → archive → popup |

**Never run destructive operations against a real account in automated tests.** Real-account testing is done by hand with the [real-account checklist](TESTING.md#real-account-checklist).
