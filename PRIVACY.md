# Privacy

Social Scrubber 98 runs entirely inside your Firefox profile. There is no Social Scrubber 98 server, account, analytics, advertising or telemetry. The manifest declares `data_collection_permissions: { required: ["none"] }`.

## What the extension reads

- **Your own posts and comments** on the platforms you choose to scan: the text (and post title), date, subreddit, video or replied-to account, score or likes, and permalink. They are read from the platform's own pages in a tab or window that Social Scrubber 98 opens, using the session you are already signed in with.
- **Which account is signed in.** For Reddit that is the username and account id. For Google it is the account name and e-mail address the page shows. For X it is the @handle and display name shown in the sidebar. For Bluesky it is the handle shown in bsky.app's navigation, resolved to your account's public DID. This is used only to make sure operations never touch a different account.

## What it never reads or stores

- Passwords, cookies, session tokens or OAuth tokens. Reddit's anti-CSRF "modhash" is used only inside the Reddit tab for the duration of a request. It is never returned to the extension, stored or logged.
- Anything on websites other than `old.reddit.com`, `www.reddit.com`, `myactivity.google.com`, `x.com` and `bsky.app`. Code is only injected into those pages, and only into tabs Social Scrubber 98 opened itself, while it is working.

## What is stored locally (in this Firefox profile)

| Data | Where | How to remove |
| --- | --- | --- |
| Scanned posts and comments (text optional) | IndexedDB | Settings › Privacy › Clear Cached Comments |
| Job and per-comment operation history | IndexedDB | Settings › Privacy › Clear Operation History |
| Activity log (no comment text; account names masked) | IndexedDB | Activity Log › Clear Log, or Settings › Privacy |
| Internal backups (automatic pre-job snapshots and records of exports) | IndexedDB | Backups tab, or Settings › Privacy |
| Settings | `browser.storage.local` | Settings › Privacy › Reset Application Settings |

- Turn off **Settings › Backups › Store original comment text** to keep comment text in memory only. It is gone when the browser closes, and any already-stored text is removed immediately.
- Logs and finished jobs are pruned automatically after the retention period you choose (default 30 days).
- **Remove Everything** deletes all of the above.

## Backups you export

Exported files (JSON, CSV, HTML) are saved with Firefox's normal download flow to a location you choose. They are never uploaded anywhere. They contain your comments' text and metadata, but no tokens or credentials. The HTML archive works offline and loads nothing from the internet. Treat these files as personal data.

## Network activity

The only network requests are:

- the ones the platforms' own pages make, plus Reddit requests made from inside a Reddit tab, and button clicks on Google My Activity, x.com and bsky.app pages on your behalf;
- for Bluesky, **public, read-only** AT Protocol requests to `public.api.bsky.app`, `plc.directory` and the server that hosts your account (your PDS). These list your public posts, look up like counts and handles, and confirm deletions. They carry no cookies, passwords or tokens, the same data anyone can read.

No request ever goes to any other host.

## Limits of deletion

Deleting or overwriting a comment does not necessarily remove it from third-party archives, search engine caches, backups, screenshots, replies that quote you, notification e-mails or moderation records. A backup cannot restore a deleted comment to its original location.
