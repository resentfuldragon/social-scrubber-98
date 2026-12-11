# Testing

```sh
pnpm test        # all automated suites (Vitest)
pnpm typecheck
pnpm test:ui     # Control Panel end-to-end in Chromium (development harness, fixture data)
```

Automated tests **never** touch real accounts. Platform behaviour is exercised against **simulated** sites:

- `packages/platform-reddit/tests/fake-reddit.ts`: a fake Reddit HTTP server (session, modhash, listings with a 1,000-item cap, info, edit, delete, rate-limit headers).
- `packages/platform-x/tests/fake-x.ts`: a jsdom x.com with a virtualised "Posts & replies" timeline that recycles posts while scrolling, reply threads, reposts, a pinned post, post pages with the More menu, confirmation sheet and toasts, deleted-post pages, and the login page.
- `packages/platform-bluesky/tests/fake-bluesky.ts`: a fake AT Protocol network (resolveHandle, PLC DID documents, a PDS with paginated listRecords and getRecord/RecordNotFound, getPosts, getProfiles, 429 with RateLimit-Reset) and a jsdom bsky.app with the test IDs from Bluesky's open-source app.
- `packages/platform-youtube/tests/fake-my-activity.ts`: a jsdom page modelled on the public characteristics of My Activity (aria-labels, date groups, infinite scroll, confirm dialog, toast, reload).
- `apps/firefox-extension/tests/fake-browser.ts`: a subset of the WebExtension API.

Passing these proves the code handles the modelled behaviour. **It does not prove the live sites behave the same way.** See the live-test checklist in [PLATFORM-INTEGRATION.md](PLATFORM-INTEGRATION.md).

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

## Manual test plan (live, disposable accounts)

See "Live-test checklist" in [PLATFORM-INTEGRATION.md](PLATFORM-INTEGRATION.md). Record outcomes in [PROGRESS.md](PROGRESS.md).
