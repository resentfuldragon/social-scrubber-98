# Architecture

Social Scrubber 98 is a pnpm/TypeScript monorepo. Everything except the thin Firefox layer is browser-independent so that a Chromium extension and an Electron desktop edition can reuse it.

```
┌──────────────────────────── apps/firefox-extension ────────────────────────────┐
│  popup/  dashboard/ (Control Panel)  settings/          ← UI pages (ES modules)  │
│        │ runtime.Port "ss98-control" (typed RPC + events)                       │
│  background/index.ts  (MV3 event page = composition root)                       │
│     IndexedDbDatabase · StorageAreaKeyValueStore · PlatformRegistry             │
│     FirefoxPageSession ──tabs/windows/scripting──► worker tab on the platform   │
│        ▲ runtime.Port "ss98-agent:<platform>"          │ executeScript (on demand)│
│        └──────────────────────────────── content/<platform>-agent.js (IIFE)     │
└──────────────────────────────────────────────────────────────────────────────────┘
          uses ▼                                   uses ▼
┌─ packages/core ───────────────────────┐  ┌─ packages/platform-* ──────────────────┐
│ ScrubberService (application facade)  │  │ descriptor  (capabilities, columns…)   │
│ BulkEngine · QueueStore · ItemStore   │  │ adapter     (background side logic)    │
│ filters · backup exporters · logger   │  │ agent       (runs inside the platform  │
│ registry · settings · random words    │  │              page, no credentials out) │
└───────────────┬───────────────────────┘  └───────────────┬────────────────────────┘
                │ depends only on interfaces                │
┌───────────────▼────────┐ ┌───────────────┐ ┌─────────────▼──────┐ ┌──────────────┐
│ shared-types           │ │ storage       │ │ browser-bridge     │ │ entitlements │
│ model, errors, adapter │ │ Collection,   │ │ RpcClient/serveRpc │ │ all unlocked │
│ contract, settings     │ │ KeyValueStore │ │ PageSession        │ │              │
└────────────────────────┘ └───────────────┘ └────────────────────┘ └──────────────┘
                           ui-retro: CSS + DOM components + pixel-art icons (UI only)
```

## Packages

| Package | Responsibility | Depends on |
| --- | --- | --- |
| `shared-types` | Data model (`ContentItem`, `JobRecord`, `TaskRecord`…), `PlatformError`, the `PlatformAdapter` contract, `PlatformDescriptor` and capabilities, settings, filter and log types | — |
| `entitlements` | `EntitlementProvider` interface; `UnlockedEntitlements` (everything enabled, no limits) | — |
| `storage` | `Collection` / `DocumentDatabase` / `KeyValueStore` interfaces; IndexedDB, in-memory and WebExtension `storage.local` implementations | shared-types |
| `core` | Bulk engine, queue persistence, filters and selection, random replacement words, backups (JSON/CSV/HTML), activity log, platform registry, settings normalisation, `ScrubberService` facade and its UI-facing API contract | shared-types, storage, entitlements |
| `browser-bridge` | Port-based RPC (`RpcClient`, `serveRpc`), the `PageSession` browser-interaction abstraction, agent hosting | shared-types |
| `platform-reddit` | Reddit descriptor, page agent (same-origin requests inside a Reddit tab), adapter (ownership, pagination, rate limiting, error mapping, verification) | shared-types, browser-bridge |
| `platform-youtube` | YouTube descriptor, My Activity page agent (DOM), adapter (batched reload verification) | shared-types, browser-bridge |
| `platform-x` | X descriptor, x.com page agent (virtualised timeline reader, post-page deletion), adapter (fresh-load verification per post) | shared-types, browser-bridge |
| `platform-bluesky` | Bluesky descriptor, read-only AT Protocol client (identity, repository listing, getRecord verification, like counts), bsky.app page agent (Delete post), adapter | shared-types, browser-bridge |
| `ui-retro` | Retro CSS, DOM builder (no HTML strings), window/menu/tabs/list view/scrollbar/dialog/progress/tooltip components, original pixel-art icons | shared-types |
| `apps/firefox-extension` | Manifest, background composition root, `FirefoxPageSession`, content-script agents, popup, Control Panel, settings page, build/packaging | everything |

Packages export TypeScript source directly (`"exports": "./src/index.ts"`). Vite bundles them for the extension and Vitest runs them for tests, so there is no per-package build step.

## Data model

- **ContentItem**: one discovered post, comment or reply (`contentType`), keyed `platform:accountId:nativeId`. Posts carry `meta.title` and `meta.linkUrl`; X replies carry `meta.replyTo`. Metadata uses `null` for "the platform usually provides this, but it was unavailable" and *absent* for "not applicable". The UI shows `null` as "unavailable" and never invents values. `locator` holds adapter data needed to find the item again (fingerprint, comment id), never credentials.
- **JobRecord**: one user-authorised bulk operation. It records the platform, the **account identity it was authorised for**, the operation, replacement spec, state, pause/wait info, totals, and `requiresConfirmation` (set after a restart).
- **TaskRecord**: one comment in one job (`id = jobId:itemId`, which is what prevents duplicates), with an ordered list of **stages**, each with its own state, attempts, timestamps, error and detail:
  - `delete` → `delete, verify_delete`
  - `scramble` → `edit, verify_edit`
  - `scramble_delete` → `edit, verify_edit, delete, verify_delete`
- Task states: Pending, In Progress, Completed, Failed, Skipped, Paused, Canceled, Requires Attention. `partial = true` marks "overwritten and verified, but not deleted".

## The bulk engine (`packages/core/src/engine`)

The engine runs **one job, one task, one stage at a time**:

```
loop:
  pause/cancel requested?           → pause (tasks → Paused) / cancel (verify pending deletions, then cancel rest)
  adapter.getCurrentAccount()       → null: pause "session expired"; different id: pause "account changed"
  next pending task (by order)      → none: flush batched verifications, finish job
  for each unfinished stage:
     verify stage + batched policy  → defer to the batch (e.g. YouTube: reload page, check absence)
     destructive stage that was already started before (crash/retry)
                                    → adapter.verify() first; if already applied, mark done instead of repeating
     execute; persist stage result immediately
  on error → classify (below)
  pacing delay (user setting, never below the platform minimum)
```

| Error code | Engine behaviour |
| --- | --- |
| `rate_limited` | Visible cooldown for at least the time the platform asks (auto-wait up to 15 min, at most 5 in a row), then retry. Pauses instead if auto-wait is off. |
| `network`, `page_unavailable` | Retry with exponential back-off up to *max retries*, then pause (Requires Attention). |
| `auth_required` / `account_mismatch` | Pause immediately (Requires Attention). Resuming re-checks that the **original** account is signed in. |
| `unexpected_platform` | Stop safely (Requires Attention). Never guesses. |
| `not_found` on delete | Treated as "verify it": the verification stage decides whether it is really gone. |
| `edit_refused` (archived) | Fails the task, or skips the overwrite and deletes anyway if the user chose that option. |
| `verification_failed` | Re-checks a few times (platform caches), then fails the task. |
| other | Task fails; after N consecutive failures the job pauses. |

**Batched verification:** for YouTube, deletions are verified by reloading Google's comment history after every 10 deletions and confirming each comment is gone. Comments that reappear (Google silently dropped the deletion) are re-queued. If half or more of a batch reappears, the engine cools down for 5 minutes, which treats it as throttling.

**Restart recovery:** on start-up `restore()` converts `running`/`pending` jobs to `paused` with `requiresConfirmation = true` and in-progress tasks to `paused` (stage results preserved). Nothing destructive runs until the user confirms, and resuming re-verifies the account.

**Progress and ETA:** progress is finished tasks ÷ total. The ETA is shown only after three measured tasks, as the average of recent real durations (including pacing) × remaining. Before that it reads "Calculating…".

## ScrubberService (`packages/core/src/app`)

The application facade used by every edition. It provides scanning, one target at a time (with an account check on every page, so results from a different account are never stored), the item store (optionally keeping text only in memory), exclusions, job preview and creation (re-verifying the live account matches what the user confirmed, filtering exclusions, taking an automatic snapshot), backups, logs, settings and data removal. Its API (`ScrubberApi`) and events (`ServiceEvent`) are plain structured-clone data, so they can be carried over any transport.

## Platform adapters

Each platform supplies three things:

1. **Descriptor**: static metadata in the capability registry: capabilities (`supported`/`disabled`/`unsupported`/`planned`), operations, **targets** (what the user can aim at, e.g. Reddit "Comments" and "Posts", X "Posts" and "Comments (replies)"), filter fields, list columns, integration summary, pacing floor, limitations, compliance status. The UI builds each platform tab from it, and `PlatformRegistry.register()` refuses descriptors whose operations their capabilities do not support.
2. **Agent**: a small object of async methods that runs *inside the platform's page* (Bluesky's agent only handles the signed-in account and the Delete post click; reading and verification go through the public AT Protocol API from the adapter) (a content script today). It has a fixed set of operations, with no "fetch any URL" or "run any code" method. It returns only the whitelisted fields the adapter needs.
3. **Adapter**: implements `PlatformAdapter` on the background/host side. It holds all platform business logic and talks to the agent through a `PageSession`.

### PageSession (browser interaction abstraction)

`PageSession` (`packages/browser-bridge`) represents "a page on the platform, in the user's browser, with an agent in it": `ensureReady`, `navigate`, `reload`, `call`, `info`, `release`. Implementations:

- **Firefox:** `FirefoxPageSession` opens a worker tab (or, for YouTube, a separate focused window), checks host permissions, injects the agent with `scripting.executeScript` only when needed, waits for the agent's port hand-shake (`AgentPortRouter` validates sender and platform), and survives navigations and reloads.
- **Tests:** `InProcessPageSession` hosts agents in-process against simulated sites.
- **Future:** a Chromium version (same shape), and desktop transports (see [docs/DESKTOP-MIGRATION.md](docs/DESKTOP-MIGRATION.md)).

## Storage

`DB_SCHEMA` (in core) declares the collections: `items`, `jobs`, `tasks`, `logs`, `backups`, `exclusions`, `accounts`, plus their indexes. Implementations create stores from it: `IndexedDbDatabase` (extension), `MemoryDatabase` (tests and harness), and later SQLite. Settings use a `KeyValueStore` (`browser.storage.local`). The core never knows which implementation is active.

## UI

Vanilla TypeScript and CSS. There is no framework, which keeps the bundle small and reviewable. `ui-retro` builds DOM with an `h()` helper that cannot accept HTML strings. A repository test fails the build if `innerHTML`, `insertAdjacentHTML`, `document.write`, `eval` or `new Function` appear in source. The Control Panel keeps a client-side `Store` that caches service data and refreshes on events. The list view is virtualised (tested with thousands of rows), with sortable and resizable columns, keyboard navigation and a classic scrollbar.

Platforms with more than one target show a **Target** selector (e.g. Comments / Posts / Both). It decides what Scan reads and what the list shows. Switching it drops selections outside the new target, and Start only ever sends items of the current target, so hidden selections are never processed.

Theme tokens are CSS custom properties. There is a "High Contrast Black" theme, CSS `zoom` scaling (100/125/150%), reduced motion, and always-visible focus rectangles.

## Security model

- **Least privilege:** permissions are only `storage` and `scripting`, plus five host patterns. Bluesky's public API servers allow cross-origin reads, so they need no host permission; those calls never send credentials. No `tabs`, `cookies`, `webRequest` or `<all_urls>`, and no static content scripts.
- **Credentials stay in the page:** agents use the page's own session. The Reddit modhash never leaves the agent. Nothing reads cookies.
- **Trusted channels:** control ports are accepted only from this extension's own pages. Agent ports are accepted only from this extension's content scripts running in a tab, and only after a hello whose platform matches the port.
- **CSP:** `script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`. No remote code. The build fails if a page references a remote or inline script.
- **Untrusted content:** platform text is sanitised (control and bidi-override characters stripped, length capped), always rendered via `textContent`, and links are allow-listed by scheme and host. CSV cells are protected against formula injection. HTML archive data is embedded as escaped JSON and rendered with `textContent`.
- **Explicit authorisation:** destructive work only starts from a confirmed `createJob` (typed confirmation above a threshold). It re-confirms after restarts and re-checks the account before every comment.

## Build

`apps/firefox-extension/build.ts` uses Vite's API. Pages are built as ES modules. The background event page and each content script are built as self-contained IIFE bundles, because Firefox content scripts cannot be modules. The script writes the manifest (version from `package.json`), verifies every referenced file exists, and with `--package` writes deterministic ZIPs with a built-in ZIP writer. Output is not minified, to keep add-on review easy.
