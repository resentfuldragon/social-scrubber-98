# Testing

```sh
pnpm test        # all automated suites (Vitest)
pnpm typecheck
pnpm test:ui     # Control Panel end-to-end in Chromium (development harness, fixture data)
pnpm package && pnpm test:firefox   # the packaged add-on in real Firefox
```

Automated tests **never** touch real accounts. Platform behaviour is exercised against fakes modelled on each platform's documented or observed behaviour:

- `packages/platform-reddit/tests/fake-reddit.ts`: a fake Reddit HTTP server (session, modhash, listings with a 1,000-item cap, info, edit, delete, rate-limit headers).
- `packages/platform-x/tests/fake-x.ts`: a jsdom x.com with a virtualised "Posts & replies" timeline that recycles posts while scrolling, reply threads, reposts, a pinned post, post pages with the More menu, confirmation sheet and toasts, deleted-post pages, and the login page.
- `packages/platform-bluesky/tests/fake-bluesky.ts`: a fake AT Protocol network (resolveHandle, PLC DID documents, a PDS with paginated listRecords and getRecord/RecordNotFound, getPosts, getProfiles, 429 with RateLimit-Reset) and a jsdom bsky.app with the test IDs from Bluesky's open-source app.
- `packages/platform-youtube/tests/fake-my-activity.ts`: a jsdom page modelled on the public characteristics of My Activity (aria-labels, date groups, infinite scroll, confirm dialog, toast, reload).
- `apps/firefox-extension/tests/fake-browser.ts`: a subset of the WebExtension API.

Behaviour on the real sites is checked by hand with the [real-account checklist](#real-account-checklist).

## Stage 7 coverage matrix

| Scenario (from the brief) | Covered by |
| --- | --- |
| Empty comment histories | service: "handles an empty comment history" |
| Large histories (mock data) | service: 2,500 comments / 25 pages; Reddit: 1,200 comments across sort orders; UI e2e: 320 and 180 items in the virtualised list |
| Multiple pages of comments | Reddit pagination test; service multi-page scan |
| Dynamically loaded comments | YouTube infinite-scroll scan and deep-item deletion |
| Individual operations | engine tests with single items; Reddit adapter delete/edit/verify |
| Bulk operations | engine, Reddit and YouTube end-to-end jobs; UI e2e (80 comments) |
| Keyword filtering | core-modules filters; UI e2e |
| Date filtering | core-modules filters (range and unknown-date handling) |
| Subreddit filtering | core-modules filters; UI e2e |
| Targeting posts vs comments | core-modules: content-type filter; Reddit: separate comments/posts listings and a mixed job; X: separate post/reply scans, deleting posts only; UI e2e: Reddit and X target selectors, X deletes posts and leaves replies |
| Reddit posts | Reddit: post scan (titles, link posts), delete and verify, text-post scramble, link-post refusal, delete-anyway option |
| Bluesky posts and replies | Bluesky: identity by DID, signed-out state, complete paginated scan (250 records), exact post/reply split with likes and reply handles, delete via the page plus repository verification, non-persisting deletion, account mismatch (no clicks), already deleted, error toasts, hidden window, rate-limit and network mapping, end-to-end job deleting replies only; UI e2e |
| X posts and replies | X: auth, virtualised scanning (two window sizes), reply classification, delete + fresh-load verification, non-persisting deletion, account mismatch, already deleted, French and unknown language, error and rate-limit toasts, hidden window, end-to-end job |
| Account switching | engine: pause on change, resume refused until the original account returns; service: account change mid-scan; Reddit: agent refuses writes for a different account; YouTube: no click for a different account |
| Expired login sessions | engine: session expiry; Reddit: auth loss mapping; YouTube and Firefox: redirect to sign-in treated as signed out |
| Network interruptions | engine: retry with back-off then pause; recovery when the network returns; Reddit: fetch failure → network |
| Rate-limit handling | engine: auto-wait and pause modes; Reddit: 429, RATELIMIT message parsing, header-driven budget |
| Browser restarts | engine: restore → paused + confirmation required; queue persistence off → canceled |
| Queue recovery | engine: interrupted delete verified before repeating (no duplicate action) |
| Failed deletion attempts | engine: forbidden → failed + consecutive-failure pause; unverifiable deletion → failed |
| Failed comment edits | Reddit: archived → edit_refused; engine: delete-anyway option |
| Partial scramble-and-delete | engine: overwritten-but-not-deleted tracked as partial (job totals and item status) |
| Backup integrity | core-modules: JSON round-trip, CSV quoting and formula guard, HTML escaping; service: snapshot contents |
| Incorrect or changed page structures | YouTube: unrecognised structure → unexpected_platform (stop safely); engine: unexpected_platform pauses |
| Permission failures | Reddit: inaccessible page → permission_required; Firefox: no host permission → no tab opened |
| Task cancellation | engine: cancel running job; service: cancel scan |
| Duplicate prevention | engine: items already queued in another job are skipped; task id = job + item |
| Deletions that silently do not persist | engine (batched): re-queue and throttling cooldown; YouTube end-to-end with dropped deletions |
| Security rules | tests/security-source.test.ts |

## Real Firefox

`pnpm test:firefox` (`apps/firefox-extension/dev/firefox-smoke.ts`) installs `artifacts/…-firefox-unsigned.zip` as a temporary add-on in Firefox through geckodriver and checks:

- the background opens the welcome tab on install;
- the Control Panel (every tab, menus, About box), the popup and the options page render and talk to the background;
- the background reconnects after the Control Panel reloads;
- a complete **Bluesky job**: Check Sign-in opens a bsky.app window and injects the page agent; Scan reads the repository through the AT Protocol API from the background; the 4 replies are deleted with the page's own buttons and each deletion is verified; the 8 posts are untouched. `dev/fake-bluesky-server.ts` serves bsky.app and the API hosts over HTTPS on this machine, and Firefox is pointed at it (`network.dns.localDomains`, certificate accepted for the session only);
- no error or warning is logged by extension code (Firefox's own start-up messages are ignored). Two probes, a logged error and an uncaught exception, prove the console capture works.

It needs Firefox 140+ and geckodriver 0.36+ (`FIREFOX_BIN`, `GECKODRIVER`, or both on `PATH`), and permission to listen on port 443 (root, or `sudo sysctl -w net.ipv4.ip_unprivileged_port_start=443`). CI runs it on every push. Screenshots and the console log go to `apps/firefox-extension/dev/screenshots/firefox-*`.

## Real-account checklist

Run this with accounts you own before each release. Export a backup first, start with items you don't mind losing, and check each result on the site itself. Load the build under test from `about:debugging` (see [INSTALL.md](INSTALL.md#try-a-build-temporarily-testing)).

**General**

- [ ] The add-on installs; the welcome tab opens; every platform tab shows "Sign-in not checked yet" (or **Grant Access…** if site access was turned off).
- [ ] Interrupt a job: restart Firefox (signed install), or click **Reload** on the add-on's card in `about:debugging` (temporary install, which a restart would remove). The job comes back paused, the popup badge shows "!", and resuming asks for confirmation.

**Bluesky**

- [ ] Check Sign-in shows your handle.
- [ ] Scan with Target = Both: counts match your profile (posts vs replies).
- [ ] Delete 2 posts and 2 replies: each shows Done (verified); they are gone on bsky.app.
- [ ] Sign in to a second account in the same bsky.app window during a job: the job pauses ("account changed").

**Reddit**

- [ ] Scan with Target = Both (more than 100 comments, so paging runs).
- [ ] Delete 1 text post and 1 link post; Scramble 1 text post and 2 comments, then confirm on reddit.com that the text changed and ends with "Scrambled by Social Scrubber 98".
- [ ] Scramble and Delete 2 more; Delete 2 more. Every stage shows V (verified) in the Task Queue.
- [ ] An archived comment with "delete it anyway" on and off.
- [ ] Repeat a delete on `www.reddit.com` (Settings › Appearance › Reddit worker page).
- [ ] Switch accounts in another tab during a job: it pauses ("account changed"). Sign out during a job: it pauses ("session expired").

**X**

- [ ] X's display language is English. Scan with Target = Both: known replies show "Reply" and known posts "Post".
- [ ] Delete 2 posts and 2 replies; open each link while signed out to confirm.
- [ ] Delete 20 in one job at the default pace; no error toasts.

**YouTube**

- [ ] Scan (more than 100 comments), delete 3.
- [ ] Open each comment's `&lc=` link in a private window: the comment is gone **on YouTube**, not just from My Activity (see [PLATFORM-INTEGRATION.md](PLATFORM-INTEGRATION.md#open-question-part-of-the-real-account-checklist)).
- [ ] Delete 30 in one job; watch for comments that reappear and the throttling cooldown.

If something fails, export the Activity Log (Activity Log tab › **Export .txt**), note the platform, the step and what the site showed, and open an issue.
