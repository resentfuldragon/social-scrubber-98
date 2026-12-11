import type { PlatformDescriptor } from '@ss98/shared-types';

export const REDDIT_HOST_PERMISSIONS = ['https://old.reddit.com/*', 'https://www.reddit.com/*'];

export function redditStartUrl(host: 'old' | 'new'): string {
  return host === 'old' ? 'https://old.reddit.com/prefs/' : 'https://www.reddit.com/settings/';
}

export const redditDescriptor: PlatformDescriptor = {
  id: 'reddit',
  name: 'Reddit',
  iconId: 'reddit',
  contentTypes: ['comment', 'reply', 'post'],
  targets: [
    { id: 'comments', label: 'Comments', contentTypes: ['comment', 'reply'] },
    { id: 'posts', label: 'Posts', contentTypes: ['post'] },
  ],
  capabilities: {
    checkAuth: 'supported',
    identifyAccount: 'supported',
    scan: 'supported',
    delete: 'supported',
    edit: 'supported',
    verify: 'supported',
  },
  operations: ['delete', 'scramble', 'scramble_delete'],
  filterFields: ['subreddit', 'excludedSubreddits', 'score', 'length', 'kind'],
  columns: [
    { id: 'preview', label: 'Text', width: 330 },
    { id: 'date', label: 'Date', width: 128 },
    { id: 'context', label: 'Subreddit', width: 130 },
    { id: 'kind', label: 'Type', width: 68 },
    { id: 'score', label: 'Score', width: 56 },
    { id: 'status', label: 'Status', width: 140 },
  ],
  contextLabel: 'Subreddit',
  integration: {
    method: 'Signed-in web session (same-origin requests from a Reddit tab)',
    summary:
      'Social Scrubber 98 opens a Reddit tab in your browser and, from inside that tab, makes the same requests the Reddit website makes when you edit or delete one of your own comments or posts. Your cookies never leave the tab and no API key is used.',
    startUrl: redditStartUrl('old'),
    hostPermissions: REDDIT_HOST_PERMISSIONS,
    verification: 'Each overwrite and deletion is independently re-read from Reddit (/api/info) and compared with the expected result.',
    requiresVisiblePage: false,
  },
  pacing: { minimumIntervalMs: 2000, defaultIntervalMs: 2500 },
  limitations: [
    'Reddit listings return roughly the newest 1,000 comments per sort order. Social Scrubber 98 also reads the top, controversial and hot orders to find more, but very old comments may not be discoverable. Your Reddit data export (Settings > Privacy) lists every comment.',
    'Archived or locked comments and posts cannot be edited. They can usually still be deleted.',
    'Posts: only the body of a text post can be overwritten. Titles cannot be changed by anyone, and link, image and video posts have no editable text, so Scramble refuses them unless "delete it anyway" is ticked.',
    'Deleting a post removes your username and its text, but the title, comments by other people, and uploaded media may remain visible or cached.',
    'Deleting a comment removes your username and text from Reddit, but copies may survive in third-party archives, search engine caches, screenshots, replies that quote you, and moderation logs.',
    'Comments removed by moderators can still be deleted by you, but their text may already be hidden.',
  ],
  compliance: {
    status: 'approval_required',
    notes:
      'Reddit closed self-service Data API access in November 2025 (Responsible Builder Policy). This integration does not use an API key; it acts within the user\'s own logged-in session. Whether that is permitted for a commercially distributed product has not been reviewed with Reddit.',
    releaseBlockers: [
      'Obtain written confirmation from Reddit (or legal review) that session-based automation of a user\'s own edit/delete actions is permitted for a commercial product, or migrate to an approved OAuth integration.',
      'Confirm current rate limits for cookie-authenticated web sessions (the engine currently self-limits to at most one request per second and honours X-Ratelimit headers).',
    ],
  },
  archiveDisclaimer:
    'Deleting or overwriting Reddit comments does not necessarily remove their original contents from third-party archives, backups, search caches, screenshots, quoted replies, moderation records or other historical sources.',
};
