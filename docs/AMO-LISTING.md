# addons.mozilla.org listing

Everything to paste into the AMO Developer Hub when submitting Social Scrubber 98 as a **listed** (public) add-on. Upload `artifacts/social-scrubber-98-<version>-firefox-unsigned.zip`, and when asked whether the code is minified, concatenated or machine-generated, answer **Yes** and upload `artifacts/social-scrubber-98-<version>-source.zip`.

## Basics

| Field | Value |
| --- | --- |
| Name | Social Scrubber 98 |
| Add-on URL | `social-scrubber-98` |
| Compatibility | **Firefox** only. Untick **Firefox for Android**: the add-on opens separate windows, which Android does not support. |
| Categories | Privacy & Security; Social & Communication |
| Licence | MIT License |
| Homepage | https://github.com/resentfuldragon/social-scrubber-98 |
| Support site | https://github.com/resentfuldragon/social-scrubber-98/issues |
| Data collection | None (declared in the manifest: `data_collection_permissions: none`) |

## Summary (230 of 250 characters)

```
Bulk-delete your own YouTube comments, Reddit posts and comments, X posts and replies, and Bluesky posts and replies. Back up first, filter what to remove, and verify every deletion. Runs locally: no accounts, servers or tracking.
```

## Description

```
Social Scrubber 98 cleans up your own social media history in bulk, with the look of a 1998 desktop utility.

WHAT IT DOES
• YouTube: scan your comment history and delete comments and replies.
• Reddit: target your comments, your posts, or both. Delete them, overwrite ("scramble") them with random everyday words or your own text, signed "Scrambled by Social Scrubber 98", or overwrite and then delete.
• X (Twitter): target your posts, your replies, or both, and delete them.
• Bluesky: target your posts, your replies, or both, and delete them.

HOW IT KEEPS YOU IN CONTROL
• Scan first, then filter by keyword, date, score, length, subreddit, video or type, and pick exactly what to remove.
• Export a backup (HTML archive, JSON or CSV) before changing anything.
• Every operation needs your confirmation, showing the account, the number of items and whether a backup covers them.
• Every overwrite and deletion is checked afterwards, and the result is shown per item.
• Pause, resume or stop at any time. Jobs survive a browser restart and ask before continuing.
• The signed-in account is re-checked before every item. If it changes, processing pauses.

PRIVACY
• Works inside Firefox with the accounts you are already signed in to. No account with us, no server, no telemetry, no ads.
• Your passwords, cookies and session tokens are never read or stored.
• Scanned lists, logs and settings stay in your browser profile. Backups are files you save yourself.
• For Bluesky, your public posts are listed and deletions are confirmed through Bluesky's public API, without cookies or passwords.

GOOD TO KNOW
• Deletions cannot be undone, and copies may remain in third-party archives, screenshots or quotes.
• Some platforms limit how far back their websites list your history (X: 3,200 items; Reddit: about 1,000 per sort order).
• Keep the platform window it opens visible while it works.
• Not affiliated with or endorsed by YouTube, Google, Reddit, X or Bluesky.

Open source (MIT): https://github.com/resentfuldragon/social-scrubber-98
```

## Privacy policy

```
Social Scrubber 98 does not collect, transmit or sell any personal data.

What stays on your device: the list of your posts and comments that you scan, the activity log, your settings and your exclusions are stored in Firefox's storage for this add-on, in your profile only. You can delete them at any time in Settings > Privacy, and Firefox deletes them when you remove the add-on. Backups are files you choose to save.

What the add-on does on the sites you use: when you start a scan or an operation, it opens the platform (old.reddit.com or www.reddit.com, myactivity.google.com, x.com, bsky.app) in a tab or window, reads your own posts and comments there, and clicks the platform's own delete or edit controls on your behalf. These requests go only to that platform, as part of your normal signed-in session.

Bluesky: to list your public posts and confirm deletions, the add-on makes read-only requests to Bluesky's public API (public.api.bsky.app), the Bluesky identity directory (plc.directory) and the server that hosts your account. These requests contain no cookies, passwords or tokens.

What is never done: no passwords, cookies or session tokens are read or stored; no analytics or telemetry; no data is sent to the developer or any third party; no remote code is loaded.

Source code: https://github.com/resentfuldragon/social-scrubber-98
```

## Notes to reviewer

```
BUILD
The submitted package is built from the attached source ZIP. The bundles are not minified.
Requirements: Node.js 22.18 or newer, pnpm 10.28.0 (corepack enable).
  pnpm install --frozen-lockfile
  pnpm build
Output: apps/firefox-extension/dist/ (identical to the submitted package).
Bundles are made by Vite from TypeScript; the build script is apps/firefox-extension/build.ts.

PERMISSIONS
• storage: settings and the local item list (IndexedDB + storage.local).
• scripting: on-demand injection of a page helper (content/*-agent.js) into a tab or window the add-on itself opened on one of the five sites, when the user starts a scan or operation. There are no static content scripts; nothing runs on normal browsing.
• Host permissions for old.reddit.com, www.reddit.com, myactivity.google.com, x.com and bsky.app: the sites where the user's own posts and comments are listed and deleted.
No remote code, no eval, CSP "script-src 'self'".

NETWORK
Requests go only to those sites (from the page helpers, as the user's own session) and, for Bluesky, to the public AT Protocol API (public.api.bsky.app, plc.directory, the account's PDS) with credentials: 'omit'.

TESTING
Destructive actions only happen after an explicit confirmation dialog. To look at the UI without an account, open the Control Panel from the toolbar popup. The repository's automated tests run with: pnpm test (unit/integration), pnpm test:firefox (real Firefox: install, all pages, and a full Bluesky job against a local stand-in service).
```

## Screenshots

Upload from `docs/screenshots/` (1280×880 at 2x; AMO scales them):

1. `01-reddit-scanned.png`: the Control Panel after a scan
2. `03-confirm-dialog.png`: the confirmation before a destructive operation
3. `04-progress-window.png`: the progress window
4. `11e-bluesky-replies-selected.png`: Bluesky with replies selected
5. `15-html-archive.png`: the offline HTML backup
6. `16-popup-running.png`: the toolbar popup

The screenshots show sample data, not a real account.
