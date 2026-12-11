# Adding a platform

Adding Bluesky, Facebook, X, TikTok, Threads, Instagram or others does **not** require changes to the engine, the service, the storage layer or the Control Panel. The UI builds each platform tab from the descriptor.

## 1. Research first

Write a section in [PLATFORM-INTEGRATION.md](PLATFORM-INTEGRATION.md) and [COMPLIANCE.md](COMPLIANCE.md) covering: is there an official API that lists **the user's own** content and supports deletion or editing? What are the terms, limits and approval requirements? If automating the user's own session is the only option, list it as a release blocker until reviewed. Never plan around bypassing authentication, CAPTCHAs or published limits.

## 2. Create the package

```
packages/platform-example/
  package.json            name "@ss98/platform-example"; exports "." and "./agent"
  src/descriptor.ts       PlatformDescriptor
  src/agent/index.ts      code that runs inside the platform page (if needed)
  src/adapter.ts          PlatformAdapter implementation
  src/index.ts
  tests/                  simulated site + adapter tests
```

### Descriptor

```ts
export const exampleDescriptor: PlatformDescriptor = {
  id: 'example',
  name: 'Example',
  iconId: 'forum',                         // or add a new pixel-art icon to ui-retro
  contentTypes: ['comment', 'reply', 'post'],
  // What the user can aim at; more than one target shows a Target selector in the UI.
  targets: [
    { id: 'comments', label: 'Comments', contentTypes: ['comment', 'reply'] },
    { id: 'posts', label: 'Posts', contentTypes: ['post'] },
  ],
  capabilities: { checkAuth: 'supported', identifyAccount: 'supported', scan: 'supported', delete: 'supported', edit: 'unsupported', verify: 'supported' },
  operations: ['delete'],                  // must match capabilities (the registry enforces this)
  filterFields: ['kind', 'length'],        // universal filters are always shown
  columns: [ { id: 'preview', label: 'Comment', width: 320 }, { id: 'date', label: 'Date', width: 128 }, { id: 'status', label: 'Status', width: 140 } ],
  contextLabel: 'Post',
  integration: { method: '…', summary: '…', startUrl: 'https://example.com/me/comments', hostPermissions: ['https://example.com/*'], verification: '…', requiresVisiblePage: false },
  pacing: { minimumIntervalMs: 2000, defaultIntervalMs: 3000 },
  limitations: ['…'],
  compliance: { status: 'personal_use_unreviewed', notes: '…', releaseBlockers: ['…'] },
  archiveDisclaimer: 'Deleting … does not necessarily remove …',
};
```

### Agent (runs in the page)

- Expose a **fixed** set of async methods (`whoami`, `list`, `delete`, …). Never expose "fetch any URL" or "run code".
- Use the page's own session. Never return cookies, tokens or CSRF values to the caller.
- Return only the fields the adapter needs.
- Re-check the signed-in identity immediately before any write, given the expected account id.
- Report unexpected page structure as an error. Do not guess.

### Adapter (background / host side)

Implement `PlatformAdapter` from `@ss98/shared-types` with a `PageSession` from `@ss98/browser-bridge`:

- `prepare` → `session.ensureReady({ url, reusePrefixes, visible })`
- `checkAuth`, `getCurrentAccount` → stable account `id` (used for safety comparisons) and a `displayName`
- `scan(cursor, signal, { target })` → pages of `DiscoveredItem` for one target, with an opaque cursor. The service scans each selected target in turn. Keep only the signed-in user's items. Use `null` for unavailable metadata.
- `deleteItem` / `editItem` → acknowledge or throw a `PlatformError` with the right code (`rate_limited` with `retryAfterMs`, `auth_required`, `account_mismatch`, `not_found`, `edit_refused`, `unexpected_platform`, …)
- `verify` / `verifyMany` and `verificationPolicy` → `immediate` if the platform can be re-read per item, `batched` if verification needs a page reload

## 3. Register it

Firefox (`apps/firefox-extension/src/background/index.ts`):

```ts
registry.register(exampleDescriptor, () =>
  new ExampleAdapter(new FirefoxPageSession({ platform: 'example', agentFile: 'content/example-agent.js', hostPermissions: EXAMPLE_HOST_PERMISSIONS, agentHosts: ['example.com'], router })),
);
```

Then add a content script `src/content-scripts/example-agent.ts` (copy the Reddit one), add its build entry in `build.ts`, and add the host permission to `manifest.json` and the manifest test. The platform tab, filters, list columns, operation buttons, Task Queue, backups and logs all work automatically.

## 4. Test

- Write a simulated site (HTTP fake or jsdom page) and test the agent and adapter together through `InProcessPageSession`, including an end-to-end job through `ScrubberService`.
- Cover: signed out, account change, pagination end, rate limit, not found, unexpected structure, verification failure.
- Test by hand with a real account, starting with a few items, and add the platform to the real-account checklist in [TESTING.md](TESTING.md#real-account-checklist).

## Future content types

`ContentType` already includes `post`, `like`, `repost` and `saved`. To process them, add an operation (e.g. `unlike`) with its stages to `OPERATION_STAGES`, a capability, and adapter methods. Use the same pattern as delete and verify.
