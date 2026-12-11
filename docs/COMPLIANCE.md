# Compliance notes

These notes are engineering notes, not legal advice. They list the terms that apply to each integration and the items to settle before wider distribution.

## Open items

| # | Integration | Blocker | Owner action |
| --- | --- | --- | --- |
| RB-1 | Reddit | Reddit's Responsible Builder Policy (Nov 2025) requires approval for API access, and commercial use requires written approval and a contract **(secondary sources)**. This integration uses the user's own web session rather than an API key. Whether that is permitted for a commercial product is **unreviewed**. | Legal review of the Reddit User Agreement, Developer Terms and Responsible Builder Policy. Ask Reddit for written confirmation, or obtain approved OAuth access and add an OAuth transport (the adapter's agent boundary allows that). |
| RB-2 | Reddit | Rate limits for cookie-authenticated requests are undocumented. | Confirm acceptable request rates, or adopt approved API limits. |
| RB-3 | YouTube | Unverified whether deleting from Google My Activity "Your YouTube comments" deletes the comment on YouTube. | Live test (see PLATFORM-INTEGRATION.md). If it does not, implement watch-page deletion. |
| RB-4 | YouTube | Automating Google My Activity has not been reviewed against Google's Terms of Service and YouTube's Terms of Service for a commercial product. | Legal review. The YouTube Data API cannot list a user's comments, so no API alternative exists for scanning. |
| RB-8 | X | x.com page automation has not been reviewed against X's Terms of Service and automation rules. The official API is pay-per-use. | Owner's legal review (noted by the owner as their responsibility). |
| RB-9 | X | Page markers and the post/reply classification can change when X updates its site. | Real-account checklist before each release ([TESTING.md](TESTING.md#real-account-checklist)). |
| RB-10 | Bluesky | Deletion automates the user's own bsky.app page. Reads use the public, documented AT Protocol API. | Owner's review of Bluesky's terms; optionally switch deletion to atproto OAuth once a client-metadata file can be hosted. |
| RB-5 | All | Each platform can change its pages or endpoints at any time. | Run the [real-account checklist](TESTING.md#real-account-checklist) before each release. |
| RB-6 | Distribution | Done: permanent add-on ID `social-scrubber-98@resentfuldragon.github.io`; MIT licence. | Never change the ID after the first submission. |
| RB-7 | Trademarks | The UI names "YouTube", "Reddit", "X (Twitter)" and "Bluesky" (nominative use) with original, generic icons (a TV set, a speech bubble, a megaphone, a cloud). | Trademark review of the product name, store listing and screenshots. |

## Platform terms and API limits (summary)

| Platform | Terms to review | Notes |
| --- | --- | --- |
| Reddit | User Agreement (automated access clause), Developer Terms, Data API Terms, Responsible Builder Policy | Self-service API keys closed Nov 2025. Commercial use needs approval. OAuth limit is commonly cited as 100 QPM. The extension acts only on the signed-in user's own comments, at a self-limited pace. |
| YouTube / Google | YouTube Terms of Service, Google Terms of Service, YouTube API Services Terms (if the API is ever used) | Data API: no way to list a user's own comments. `comments.delete` costs quota and needs OAuth verification for a sensitive scope. |
| Bluesky | Bluesky Terms of Service, Community Guidelines, AT Protocol developer guidelines | Public read API is free and documented. Deletion is done one post at a time in the user's own session, at least 2 s apart. |
| X | X Terms of Service, X Rules (platform manipulation / automation), Developer Agreement (if the API is ever used) | API is pay-per-use with no free tier for new developers. The extension deletes only the signed-in user's own posts and replies, one at a time, at least 3 s apart. |

The extension never bypasses authentication, CAPTCHAs, access controls or published limits. If it meets one, it pauses and tells the user.

## Browser extension marketplace policies

### Mozilla Add-ons (AMO)

- **Data collection consent:** new extensions must declare `data_collection_permissions`. Declared as `required: ["none"]`.
- **Source code submission:** bundled code requires submitting source plus build instructions. `pnpm package` produces `…-source.zip`. Output is not minified, to ease review.
- **No remote code:** all code is bundled, CSP is `script-src 'self'`, and the build fails on remote or inline scripts.
- **Permissions justification:** `storage` (settings), `scripting` (inject the page agent only into worker tabs it opened), host permissions for the five platform hosts (`old.reddit.com`, `www.reddit.com`, `myactivity.google.com`, `x.com`, `bsky.app`). Bluesky's public API servers (`public.api.bsky.app`, `plc.directory`, the user's PDS) are reached through CORS without host permissions, read-only and without credentials. Disclose this in the AMO listing. No `tabs`, `cookies`, `webRequest` or `<all_urls>`.
- **Privacy policy:** AMO requires one when an add-on handles personal data. The listing text is in [AMO-LISTING.md](AMO-LISTING.md).
- **Validation:** `pnpm lint:addon` (web-ext 10.8 with addons-linter) reports 0 errors, 0 warnings and 0 notices. `pnpm test:firefox` installs the package in Firefox 162 and runs it.

### Chrome Web Store (future Chromium edition)

Requires single-purpose justification, limited-use disclosure for user data, a privacy policy, and justification for host permissions and `scripting`. Remote code is disallowed under MV3.

## Privacy obligations

- Only local processing. No personal data leaves the device except to the platform itself as part of the user-requested operation. See [PRIVACY.md](../PRIVACY.md).
- Comment text and account identifiers are personal data under GDPR/UK GDPR and similar laws. The user controls retention, can disable text storage, and can delete everything.
- If a future edition adds any server (licensing, sync, reports), it needs a new privacy review, a manifest data-collection update, and a consent UI. The architecture keeps that optional.

## Third-party software licences

Runtime bundles contain **only first-party code**. No third-party code is shipped in the extension.

| Package | Used for | Licence | Shipped? |
| --- | --- | --- | --- |
| typescript | Type checking | Apache-2.0 | No |
| vite (+ esbuild, rollup) | Bundling | MIT | No |
| vitest | Tests | MIT | No |
| jsdom | DOM tests | MIT | No |
| fake-indexeddb | IndexedDB tests | Apache-2.0 | No |
| @types/firefox-webext-browser, @types/node, @types/jsdom | Types | MIT | No |
| playwright (pre-installed in dev containers, not a dependency) | UI end-to-end run | Apache-2.0 | No |
| web-ext (includes addons-linter) | Linting and signing | MPL-2.0 | No |
| selenium-webdriver | Real-Firefox test | Apache-2.0 | No |

**Fonts:** none are bundled. The UI uses the operating system's fonts (`MS Sans Serif`, `Microsoft Sans Serif`, `Tahoma`, then generic fallbacks).

**Icons:** an original pixel-art set drawn for this project (`packages/ui-retro/src/icons/pixel-art.ts`). Platform icons are generic and are not the platforms' logos.

**Visual design:** original CSS inspired by late-1990s desktop conventions (bevels, title bars, grey palette). No Microsoft assets, bitmaps or fonts are included.

## Feature flags

There are no payments, licence checks or usage limits. `@ss98/entitlements` defines feature flags (`basic_comment_deletion`, `comment_scrambling`, `custom_replacement_text`, `advanced_filtering`, …) behind an `EntitlementProvider` interface. The only provider, `UnlockedEntitlements`, enables everything. The flags exist so that a build can switch features on or off without touching the engine or UI.
