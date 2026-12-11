# Platform integration

This document records the research done before the adapters were written (November 2026), the integration method chosen for each platform and why, how outcomes are verified, and what still needs live verification.

> Research constraint: the build environment's network policy blocked direct fetches of `support.google.com`, `youtube.com`, `redditinc.com` and `support.reddithelp.com`. Findings below come from web search results and from public GitHub sources. Items marked **(secondary)** should be re-checked against the primary page before release.

---

## YouTube

### Options considered

| Option | Can list *your* comments? | Can delete? | Notes |
| --- | --- | --- | --- |
| YouTube Data API v3 (`commentThreads.list`, `comments.delete`) | **No.** There is no "mine" filter for comments you authored; you can only list threads per video or channel and compare `authorChannelId`. ([comments guide](https://developers.google.com/youtube/v3/guides/implementation/comments), [commentThreads.list](https://developers.google.com/youtube/data/reference/rest/v3/commentThreads/list)) | Yes, with OAuth scope `youtube.force-ssl` | Requires a Google Cloud project, OAuth consent verification for a sensitive scope, and daily quota. Cannot discover a user's comment history, so it is unsuitable. |
| YouTube internal "InnerTube" endpoints | Possibly | Possibly | Undocumented, needs session-derived auth headers. Rejected: relies on undocumented internals and handling session credentials. |
| **Google My Activity "Your YouTube comments" page** (where `https://www.youtube.com/feed/history/comment_history` leads) | **Yes**, the user's own history page | Through the page's own **"Delete activity item"** buttons | **Chosen.** Automates exactly what the user can do by hand, in their signed-in browser. |

### Chosen method

1. Open `https://www.youtube.com/feed/history/comment_history` (the entry point specified in the product brief) in a **separate, visible window**. YouTube sends the user to Google My Activity (`myactivity.google.com/page?…&page=youtube_comments`), keeping `/u/N/` and brand-account path segments.
2. If the page is not in English, reload with `hl=en` so date headings ("Today", "Nov 20", "March 5, 2021") and labels can be parsed.
3. The page agent (`packages/platform-youtube/src/agent`) parses rendered items without relying on Google's obfuscated class names:
   - item roots are found from `[aria-label^="Delete activity item"]` buttons, climbing to the largest ancestor that contains only that button and no date heading;
   - video link and title come from `youtube.com/watch|shorts|post` links, and the comment id from the link's `lc` parameter when present (an `lc` containing `.` means a reply);
   - comment text comes from leaf text blocks, excluding "Commented on …" lines, the time/"Details" line and boilerplate;
   - the date comes from the nearest preceding date heading plus the item's time label, in the browser's time zone;
   - the account comes from the header's `aria-label="Google Account: Name (email)"`.
4. More history loads by scrolling the last item into view (and clicking "Load more" if present) until `Looks like you've reached the end` appears.
5. **Delete:** re-check the signed-in account, find the item (loading more if needed), click its delete control, confirm a dialog if one appears, and wait until the item leaves the page. If Google shows an error toast, the job pauses.
6. **Verify (batched):** every 10 deletions the page is **reloaded from Google** and each deleted comment must be absent (proven by loading history past its date, or to the end). Comments that reappear are re-queued.

Evidence that informed this design ([cprima's public script](https://gist.github.com/cprima/2f7ea8e353c18a666506021c85e9773d) and its comments, 2023–2026): the `Delete activity item` aria-label and the end-of-list text are stable markers, and **users report deletions that look successful in the UI but reappear after a refresh when done quickly**, roughly 10 at a time. Social Scrubber 98 therefore never treats "the item disappeared" as proof. It verifies after a fresh load.

### Open question (release blocker)

Public sources disagree on whether deleting from "Your YouTube comments" in My Activity deletes the comment **on YouTube** or only the activity record. YouTube Help documents deleting from comment history (see [View, organize, or delete comments](https://support.google.com/youtube/answer/6000976)). Several third-party guides claim the opposite **(secondary)**. Social Scrubber 98 can only confirm that the comment no longer appears in Google's comment history. **Before release, live-test with a disposable account:** delete through the extension, then open the video's `&lc=` permalink logged out and confirm the comment is gone. If My Activity deletion turns out not to remove the comment, the YouTube adapter needs a second strategy: open each video's `lc` permalink and use the comment's own ⋮ → Delete. That would need host permission for `www.youtube.com`, and the adapter interface already accommodates it.

### Limitations

Listed in the descriptor and shown in **Help › Known Limitations**: the window must stay visible; dates are parsed in English; channel names are usually unavailable; comments without an `lc` link are matched by a fingerprint of video, text and time; brand accounts need the correct channel selected in YouTube first; comments on deleted videos are not listed. Overwriting YouTube comments is **disabled by design**.

---

## Reddit

### Options considered

| Option | Status (Nov 2026) |
| --- | --- |
| Official Data API with OAuth app ("script"/"installed" app) | Self-service API keys were closed on **11 Nov 2025** under Reddit's **Responsible Builder Policy**. New OAuth apps or tokens need explicit approval, and commercial use needs written approval and a contract. **(secondary:** [molehill.io](https://molehill.io/blog/reddit_killed_self-service_api_keys_your_options_for_automated_reddit_integration), [redditapis.com](https://www.redditapis.com/blogs/reddit-data-api-2026)**)** |
| **The user's own signed-in web session** (requests from inside a Reddit tab, as the website makes them) | **Chosen.** No API key. Used by long-standing tools that act on the user's own content, e.g. [PowerDeleteSuite](https://github.com/j0be/PowerDeleteSuite) and AMO-listed add-ons such as [Bulk Delete Reddit History](https://addons.mozilla.org/addon/bulk-delete-reddit-history/). |
| Scraping HTML / clicking buttons on new Reddit | Rejected: more fragile and no safer than the same-origin requests the site itself makes. |

### Chosen method

The Reddit page agent (`packages/platform-reddit/src/agent`) runs inside a Reddit tab (`old.reddit.com` by default, `www.reddit.com` optional) and exposes five fixed operations:

| Agent method | Request (same origin, user's cookies) |
| --- | --- |
| `whoami` | `GET /api/me.json` → username and account id. The **modhash** stays inside the agent. |
| `listing` | `GET /user/<name>/comments.json` (comments) or `GET /user/<name>/submitted.json` (posts), each with `?limit=100&sort=<new|top|controversial|hot>[&t=all]&after=<t1_…|t3_…>&raw_json=1` |
| `info` | `GET /api/info.json?id=t1_a,t1_b…&raw_json=1` (up to 100) |
| `edit` | `POST /api/editusertext` (`api_type=json`, `thing_id`, `text`, `uh=<modhash>`), after a fresh identity check |
| `del` | `POST /api/del` (`id`, `uh=<modhash>`), after a fresh identity check |

**Posts** (`t3_` ids) use the same delete, edit and info endpoints as comments (`t1_`). Only a text post's body can be overwritten. Titles can never be edited, and link, image and video posts have no editable body, so the adapter refuses to "scramble" them (`edit_refused`) before sending anything. With **Scramble and Delete** plus "delete it anyway" ticked, such posts are deleted without an overwrite. A deleted post shows author `[deleted]` in `/api/info`, which is what verification checks. The title and other people's comments remain visible on Reddit.

The adapter then:

- scans each **target** separately: comments from the comments listing, posts from the submitted listing;
- keeps only items whose author is the signed-in user;
- paginates with `after`. Reddit listings stop at about **1,000 items per sort order**, so when the `new` listing is capped it also walks `top`, `controversial` and `hot` and warns that very old comments may need the Reddit data export;
- self-limits to **at most one request per second** and honours `X-Ratelimit-Remaining` / `X-Ratelimit-Reset` (sleeping briefly, or raising a rate-limit pause), `Retry-After`, HTTP 429 and `RATELIMIT` API errors ("try again in N minutes");
- maps `TOO_OLD`/archived/locked to `edit_refused`, `NOT_AUTHOR` to `not_owner`, and 401/403 (after re-checking identity) to `auth_required` or `account_mismatch`;
- **verifies** each overwrite (`/api/info` returns exactly the replacement text) and each deletion (`/api/info` shows author `[deleted]`, or no longer returns the comment).

Lorem Ipsum replacement text is generated locally from ASCII letters, spaces, commas and periods only, so Markdown rendering cannot change it and verification can compare it exactly.

### Rate limits

Reddit's documented OAuth limit is commonly cited as 100 queries per minute averaged over 10 minutes, with `X-Ratelimit-*` headers **(secondary:** [PRAW docs](https://praw.readthedocs.io/en/latest/getting_started/ratelimits.html), [reddit wiki](https://github.com/reddit/reddit/wiki/api)**)**. Limits for cookie-authenticated web requests are not published. The engine's defaults (2.5 s between comments, at most 1 request/s, 3–5 requests per comment) stay well below the OAuth figure and react to any limit Reddit signals.

### Open questions (release blockers)

- Whether session-based automation of a user's own edits and deletions is acceptable under Reddit's User Agreement and Responsible Builder Policy for a **commercial** product. See [COMPLIANCE.md](COMPLIANCE.md).
- Live verification of every endpoint above with a disposable account, on both `old.reddit.com` and `www.reddit.com`.
- Confirm that Firefox MV3 content-script `fetch()` sends same-origin requests with the page's cookies. Mozilla's stated intent is that MV3 content scripts make requests "as that origin" ([bug 1578405](https://bugzilla.mozilla.org/show_bug.cgi?id=1578405)). If not, switch the agent to `window.content.fetch` (Firefox-specific page-context fetch).

---

## X (Twitter)

### Options considered

| Option | Status (Nov 2026) |
| --- | --- |
| Official X API (`DELETE /2/tweets/:id`, user timelines) | **Pay-per-use** for new developers with no free tier (Basic/Pro subscriptions closed to new sign-ups). This conflicts with the "no paid API" requirement. **(secondary:** [docs.x.com pricing](https://docs.x.com/x-api/getting-started/pricing), [TechCrunch](https://techcrunch.com/2025/10/21/x-is-testing-a-pay-per-use-pricing-model-for-its-api), [Open Terms Archive](https://opentermsarchive.org/en/memos/x-replaces-its-dollar200-entry-level-api-plan-with-a-pay-per-use-model/)**)** |
| x.com internal GraphQL (`DeleteTweet`) with copied session headers | Used by some tools (e.g. de-x). Rejected: needs copying session tokens and undocumented internal endpoints. |
| **x.com page automation** in the user's signed-in browser | **Chosen.** Clicks the user's own More → Delete → Delete buttons, like long-standing community scripts ([lucahammer gist](https://gist.github.com/lucahammer/1aa16b4d3c1fb04035839da5ef699d65), maintained through 2026) and AMO add-ons ([Twitter Deleter](https://addons.mozilla.org/addon/twitter-deleter/), [Xweep](https://addons.mozilla.org/addon/xweep-bulk-delete/)). |

### Chosen method

1. Open `https://x.com/home` in a separate visible window. Read the signed-in account from the sidebar profile link (`a[data-testid="AppTabBar_Profile_Link"]`).
2. **Scan:** open `https://x.com/<handle>/with_replies`. X's help says this tab shows the **3,200 most recent posts and replies**; the Posts tab shows only 800 ([X Help: missing posts](https://help.x.com/en/using-x/missing-posts)). The timeline is virtualised, so the agent scrolls one screen at a time and records every post the moment it renders (`article[data-testid="tweet"]` inside `[data-testid="cellInnerDiv"]`). Each post's id, author and date come from its `a[href*="/status/"] time[datetime]` link.
   - Other people's posts and reposts ("You reposted") are skipped by author.
   - **Reply detection:** an item is a reply if it shows "Replying to @…", or if the post directly above it in the timeline is someone else's (X shows the post being answered above the reply). Replies to your own posts (threads) count as posts. Items seen only at the very top of the rendered window are held back briefly until they are seen with their context.
   - Likes are read from the action bar's `aria-label` ("… 12 likes …").
3. **Delete:** open the post's own page `https://x.com/<handle>/status/<id>`, re-check the signed-in handle, click the post's `[data-testid="caret"]` ("More"), choose the menu item whose text is "Delete" (English plus a few other languages), and confirm with `[data-testid="confirmationSheetConfirm"]`. A toast such as "Your post was deleted", or the post disappearing, acknowledges it. Error toasts pause the job: "Something went wrong" is treated as a network error, rate-limit wording as a 15-minute cooldown.
4. **Verify:** load the post's page **fresh** and require X's "this page doesn't exist" state (`[data-testid="error-detail"]` or equivalent text). If the post is still shown, the deletion is retried and then reported as failed.

Community reports (2025–2026) say the confirm button must be waited for, X's UI must be in English, and slower "human-speed" pacing avoids problems. The adapter waits for every element, recognises a few languages, and enforces at least 3 seconds between posts (5 by default).

### Limitations and open questions

Listed in the descriptor: the 3,200-item limit (older posts need X's data archive), English UI, a visible window, reply classification by heuristic, reposts and likes not handled, and X's warning that mass deletion can make posts temporarily missing from profiles. **Not live-verified:** every selector above and the reply heuristic. A future version could import the archive's `tweets.js` to reach posts beyond 3,200.

---

## Bluesky

### Options considered

| Option | Notes |
| --- | --- |
| **Public AT Protocol API, read-only** (`com.atproto.repo.listRecords`, `getRecord`, `com.atproto.identity.resolveHandle`, `app.bsky.feed.getPosts`, `app.bsky.actor.getProfiles`) | **Chosen for scanning and verification.** Official, documented and free. Reads the user's whole repository (no listing cap). Replies carry a `reply` field, so post vs reply is exact. No authentication is needed because posts are public. Servers send `Access-Control-Allow-Origin: *` (`cors()` in the atproto PDS/AppView source) and `RateLimit-*` headers with the reset time in Unix seconds. |
| API deletion with an **app password** (`createSession` + `deleteRecord`) | Rejected for now. The user would have to paste an app password that the extension would need to keep, which conflicts with "store no passwords". Bluesky also steers new apps towards OAuth ([atproto OAuth](https://atproto.com/blog/oauth-atproto), [scopes guide](https://atproto.com/guides/scopes)). |
| API deletion with **atproto OAuth** | The best long-term option. It needs a client-metadata JSON file hosted at a public HTTPS URL (the client_id), so it waits until the product has a domain. The adapter's delete step can be swapped without other changes. |
| **bsky.app page automation** for deletion | **Chosen for deletion.** Uses the user's own signed-in bsky.app window and Bluesky's own buttons. |

### Chosen method

1. **Account:** open `https://bsky.app/` in a visible window. The signed-in handle comes from the navigation link `a[aria-label="Profile"][href="/profile/<handle>"]` and is resolved to a DID with `com.atproto.identity.resolveHandle`. The **DID** is the account id for all safety checks, so a handle change does not look like a different account.
2. **Scan:** resolve the DID document (`plc.directory/<did>` or `did:web`) to find the user's PDS. Page through `com.atproto.repo.listRecords?collection=app.bsky.feed.post&limit=100`. Records with `reply` are comments (replies); the rest are posts. Like counts come from `app.bsky.feed.getPosts` (25 at a time) and replied-to handles from `app.bsky.actor.getProfiles` (25 at a time, cached). Both are best-effort: on failure the values show as unavailable.
3. **Delete:** open `https://bsky.app/profile/<did>/post/<rkey>`. Re-check that the navigation shows the same account, then find the thread's main post. Every post on a thread page is `[data-testid="postThreadItem-by-<handle>"]`, but neighbouring posts render as links (`href`) and the main post does not. Then click `[data-testid="postDropdownBtn"]` → `[data-testid="postDropdownDeleteBtn"]` ("Delete post") → `[data-testid="confirmBtn"]` in `[data-testid="confirmModal"]` ("Delete this post?"). The "Post deleted" toast (or the post disappearing) acknowledges it. "Failed to delete post" pauses the job.
4. **Verify:** `com.atproto.repo.getRecord` on the user's PDS must return `RecordNotFound`. This checks the repository itself, independent of the page.

The page markers were taken from Bluesky's open-source web app (`bluesky-social/social-app`: `PostMenuItems.tsx`, `PostMenu/index.tsx`, `Prompt.tsx`, `ThreadItemAnchor.tsx`, `ThreadItemPost.tsx`, `LeftNav.tsx`, read at commit `d7cf257`, December 2026). The API shapes come from the official lexicons in `bluesky-social/atproto`.

### Limitations and open questions

Delete only: Bluesky allows editing only briefly after posting, so scrambling isn't offered. Reposts and likes are separate record types and are a natural next step. **Not live-verified:** the bsky.app markers, and API reachability from Firefox. The environment that built this could not reach Bluesky's servers; behaviour was checked against the official source and lexicons.

---

## Firefox platform notes

- **Background lifetime:** MV3 event pages are unloaded when idle. A background page stays loaded while message ports are open ([MDN background scripts](https://developer.mozilla.org/docs/mozilla/add-ons/webextensions/background_scripts); [bug 1905504](https://bugzilla.mozilla.org/show_bug.cgi?id=1905504), [bug 1851373](https://bugzilla.mozilla.org/show_bug.cgi?id=1851373)). The worker-tab agent and open Control Panel or popup hold ports during work. If Firefox unloads the page anyway, the restart-recovery path pauses the job and asks before resuming.
- **Data consent:** new extensions must declare `browser_specific_settings.gecko.data_collection_permissions` ([Mozilla Add-ons blog](https://blog.mozilla.org/addons/2025/10/23/data-collection-consent-changes-for-new-firefox-extensions/), [Extension Workshop](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/)). It is declared as `none`.
- **Hidden tabs:** pages in background tabs stop rendering, which stalls infinite scrolling. YouTube therefore uses a separate visible window. The agent detects a hidden page and pauses with an explanation instead of silently stalling.

## Live-test checklist

Use a **disposable test account** for each platform. Never use a personal account for first runs.

1. Install the unsigned build temporarily. Grant site access.
2. Reddit: check sign-in, scan with Target = Both (more than 100 comments so pagination runs). Delete 1 text post and 1 link post, scramble 1 text post, scramble 2 comments, then confirm on reddit.com that the text changed. Scramble-and-delete 2 more, delete 2 more. Confirm on the site and in the Task Queue that every stage shows V (verified). Try an archived comment with "delete anyway" on and off. Repeat on `www.reddit.com` (Settings › Appearance › Reddit worker page).
3. Reddit: switch accounts in another tab during a job and confirm it pauses with "account changed". Sign out during a job and confirm it pauses with "session expired".
4. YouTube: scan (more than 100 comments), delete 3. Open each `lc` permalink in a private window and confirm the comment is gone **on YouTube** (the open question above). Delete 30 in one job and watch for reappearing items and the throttling cooldown.
5. X: set X's language to English. Scan with Target = Both and check that a handful of known replies are typed "Reply" and known posts "Post". Delete 2 posts and 2 replies, then open each permalink logged out. Delete 20 in one job at default pacing and watch for error toasts.
6. Bluesky: sign in to bsky.app. Scan with Target = Both and compare counts with your profile. Delete 2 posts and 2 replies, and confirm in the Task Queue that each was verified against the repository. Sign in as a second account in the same window during a job and confirm it pauses.
7. Restart Firefox mid-job and confirm the job is paused, the popup badge shows "!", and resuming asks for confirmation.
8. Record results in [PROGRESS.md](PROGRESS.md) and update the descriptors' `compliance.status`.
