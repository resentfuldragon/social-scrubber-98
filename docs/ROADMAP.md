# Long-term product roadmap

This roadmap is directional. It will change based on technical feasibility, platform requirements (see [COMPLIANCE.md](COMPLIANCE.md)), user testing and costs.

## Version 0.1 — Initial Prototype *(this release)*
- Firefox extension.
- YouTube, Reddit, X (Twitter) and Bluesky scanning, with post/comment targeting on Reddit, X and Bluesky.
- Basic operations (YouTube comments: delete; Reddit comments and posts: delete, scramble, scramble and delete; X and Bluesky posts and replies: delete).
- Retro interface.

## Version 0.5 — Functional Beta
- Reliable bulk processing, validated on live test accounts.
- Advanced filters.
- Local backups.
- Persistent task queues.
- Activity logs.
- *Also planned:* import of the Reddit data-export CSV and the X archive's `tweets.js` to reach items beyond the listing limits (Reddit about 1,000 per sort order, X 3,200); a second YouTube deletion strategy if My Activity deletion proves insufficient.

## Version 1.0 — Public Release
- Stable Firefox extension.
- Complete initial functionality.
- Polished visual identity.
- Installation documentation.
- Reviewed platform compliance (release blockers RB-1 to RB-10 resolved).

## Version 1.5 — Browser Expansion
- Chromium extension.
- Chrome and other compatible browsers.
- Shared browser functionality.

## Version 2.0 — Platform Expansion
- Additional social media platforms (candidates: Facebook, Threads, Mastodon, Instagram), each subject to research and compliance review.
- Bluesky: delete through atproto OAuth (once a client-metadata file can be hosted); remove likes and reposts.
- Additional content types (likes, reposts, saved items) and YouTube community posts.
- Expanded filtering (saved presets) and account management.

## Version 3.0 — Desktop Edition
- Electron application.
- SQLite database.
- Dedicated session management.
- Advanced processing (scheduling, larger queues).
- Desktop archival tools (encrypted local archives).

## Version 3.5 — Hybrid Integration
- Native Messaging.
- Desktop and browser communication (authenticated, user-paired).
- Unified task management.

## Version 4.0 — Footprint tools
- Additional digital footprint management capabilities (footprint reports).
