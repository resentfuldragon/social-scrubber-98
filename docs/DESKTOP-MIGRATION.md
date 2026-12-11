# Future editions: Chromium, desktop and hybrid

Nothing in this document is implemented yet. It describes the integration points the current code was designed around.

## What is reused as-is

| Shared asset | Package |
| --- | --- |
| Processing engine, queue, restart recovery | `@ss98/core` (`BulkEngine`, `QueueStore`) |
| Application facade and UI API contract | `@ss98/core` (`ScrubberService`, `ScrubberApi`, `ServiceEvent`) |
| Platform adapters and page agents | `@ss98/platform-*` |
| Filters, backups/exporters, logger | `@ss98/core` |
| Data model, errors, capability registry | `@ss98/shared-types`, `@ss98/core` |
| Retro UI library and Control Panel pages | `@ss98/ui-retro`, `apps/firefox-extension/src/{dashboard,popup,settings}` |
| Entitlement definitions | `@ss98/entitlements` |

Only three things change per edition: the **storage implementation**, the **PageSession transport**, and the **channel between UI and service**.

## Chromium extension (v1.5)

`apps/chromium-extension/` would reuse every package and most of `apps/firefox-extension/src`:

- background as an MV3 **service worker** (`background.service_worker`). `ScrubberService` already restores state on start-up, which matters because service workers are terminated more aggressively.
- `ChromePageSession`: same logic as `FirefoxPageSession` with `chrome.*` APIs. The agent hand-shake and RPC are unchanged.
- IndexedDB works unchanged in service workers. Settings use `chrome.storage.local`.
- Keep-alive: the open agent port and UI ports. Chrome 116+ also extends service-worker lifetime for active ports.

## Desktop edition (v3.0, Electron)

```
Electron main process
  ScrubberService (core) ─ SqliteDatabase (implements DocumentDatabase) ─ filesystem backups
  PlatformRegistry ─ adapters with a desktop PageSession
  IPC (ipcMain.handle) carrying ScrubberApi calls + ServiceEvent pushes
Electron renderer
  the same Control Panel code, with a PortFactory backed by contextBridge IPC
```

- **Storage:** implement `DocumentDatabase` on SQLite (`better-sqlite3`). One table per collection (`id TEXT PRIMARY KEY, doc JSON`) with generated columns and indexes for the declared index fields. `DB_SCHEMA` drives table creation.
- **Sessions:** two options, both behind `PageSession`:
  1. **Dedicated session** (`DesktopBrowserPageSession`): an Electron `BrowserView`/`WebContentsView` with its own persistent partition. The user signs in to the platform inside the app. Agents are injected with `webContents.executeJavaScript` of the same bundled agent, and the RPC runs over `ipcRenderer` in a preload script. Credentials stay in that partition. The app never extracts browser cookies from other applications.
  2. **Playwright** (where a platform's terms permit automation): a `PlaywrightPageSession` using a persistent context the user signs in to. `page.evaluate` hosts the agent.
- **Scheduling, tray, multiple accounts:** the engine is already per-job and per-account. Scheduling adds a trigger that creates jobs from saved filter presets. It still requires an explicit standing authorisation stored per account, never silent destructive defaults.

## Hybrid mode (v3.5, Native Messaging)

Goal: the desktop app manages queues and storage, while operations run through the user's **existing** browser session via the installed extension.

```
Desktop app (ScrubberService, SQLite)  ⇄  native messaging host (stdio)  ⇄  extension background
                                                                              │ FirefoxPageSession
                                                                              ▼
                                                                    worker tab + page agent
```

- In the desktop app, platform adapters use a **`RelayPageSession`** whose `ensureReady/navigate/reload/call` are forwarded as messages to the extension. The extension executes them with its existing `FirefoxPageSession`, so agents and credentials never leave the browser.
- The extension declares the `nativeMessaging` permission (added only in that release) and a host manifest `social_scrubber_98` with `allowed_extensions` restricted to this add-on's ID.

### Message protocol

Messages reuse the existing RPC envelope (`{ kind: 'ss98:req', id, method, args }` and so on), wrapped in a signed frame:

```json
{ "v": 1, "session": "<pairing id>", "seq": 42, "ts": 1764200000000, "mac": "<HMAC-SHA256 hex>", "body": { "kind": "ss98:req", ... } }
```

- **Pairing:** on first connection the extension shows a pairing code in its UI. The user types it into the desktop app, and both derive a shared key (e.g. HKDF over an ECDH exchange, confirmed by the code). Keys are stored in `browser.storage.local` and the OS keychain.
- **Authentication:** every frame carries an HMAC over `session|seq|ts|body`. Frames with a bad MAC, a replayed or old `seq`, or a timestamp outside ±2 minutes are dropped.
- **Permitted operations:** the extension only serves `PageSession` methods (`ensureReady`, `navigate`, `reload`, `call`, `info`, `release`) for registered platforms and their agent method allow-lists. It never exposes cookies, arbitrary URLs or extension storage. Destructive agent methods (`del`, `edit`, `deleteItem`) are accepted only while a job the user authorised is active, and the extension shows that state in its badge.
- **User control:** the extension Settings page lists the paired desktop app with a "Revoke" button. Revoking deletes the key.

Native Messaging is **not implemented** in the current release.

## Feature flags

`EntitlementProvider` is the seam for per-edition feature sets (for example, a desktop build that enables features the browser cannot support). Both editions currently use `UnlockedEntitlements`: every feature is available.
