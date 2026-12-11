import type { PlatformDescriptor } from '@ss98/shared-types';

/** Entry point requested by the product brief; YouTube redirects it to Google My Activity. */
export const COMMENT_HISTORY_URL = 'https://www.youtube.com/feed/history/comment_history';
export const MY_ACTIVITY_ORIGIN = 'https://myactivity.google.com';
export const MY_ACTIVITY_COMMENTS_URL = `${MY_ACTIVITY_ORIGIN}/page?hl=en&utm_medium=web&utm_source=youtube&page=youtube_comments`;
export const YOUTUBE_HOST_PERMISSIONS = ['https://myactivity.google.com/*'];

export const youtubeDescriptor: PlatformDescriptor = {
  id: 'youtube',
  name: 'YouTube',
  iconId: 'youtube',
  contentTypes: ['comment', 'reply'],
  targets: [{ id: 'comments', label: 'Comments', contentTypes: ['comment', 'reply'] }],
  capabilities: {
    checkAuth: 'supported',
    identifyAccount: 'supported',
    scan: 'supported',
    delete: 'supported',
    // Overwriting YouTube comments is intentionally not offered.
    edit: 'disabled',
    verify: 'supported',
  },
  operations: ['delete'],
  filterFields: ['video', 'channel', 'kind', 'length'],
  columns: [
    { id: 'preview', label: 'Comment', width: 330 },
    { id: 'date', label: 'Date', width: 128 },
    { id: 'context', label: 'Video', width: 200 },
    { id: 'kind', label: 'Type', width: 64 },
    { id: 'status', label: 'Status', width: 140 },
  ],
  contextLabel: 'Video',
  integration: {
    method: 'Google My Activity page automation in your signed-in browser',
    summary:
      'Social Scrubber 98 opens your YouTube comment history (which YouTube shows on Google My Activity) in a separate window and uses the page\'s own "Delete activity item" buttons, exactly as you would by hand. No API key or Google Cloud project is used.',
    startUrl: COMMENT_HISTORY_URL,
    hostPermissions: YOUTUBE_HOST_PERMISSIONS,
    verification:
      'Deletions are verified in batches: the comment history page is reloaded from Google and each deleted comment must no longer be listed. Deletions that reappear are retried.',
    requiresVisiblePage: true,
  },
  pacing: { minimumIntervalMs: 2000, defaultIntervalMs: 3000 },
  limitations: [
    'Keep the YouTube comment history window visible while scanning or deleting: browsers pause loading in hidden tabs.',
    'Comments are read from the page in English (the page is opened with hl=en) so dates and labels can be parsed. Dates use your browser\'s time zone.',
    'Google does not show a channel name for each comment, so the Channel column is usually "unavailable".',
    'Comment IDs are only available when Google links the comment directly; otherwise comments are matched by a fingerprint of video, text and time.',
    'Brand-account channels may show a different comment history; switch to the channel in YouTube first, then open the history from the Control Panel.',
    'Google may silently ignore deletions made too quickly. Social Scrubber 98 detects this by reloading the page and re-queues comments that reappear.',
    'Comments on deleted videos, and comments YouTube removed, do not appear in the history and cannot be managed here.',
  ],
  compliance: {
    status: 'personal_use_unreviewed',
    notes:
      'The YouTube Data API cannot list a user\'s own comments, so this integration automates the user\'s own signed-in comment history page. It has not been reviewed against Google\'s Terms of Service for commercial distribution.',
    releaseBlockers: [
      'Live-verify that deleting an item from "Your YouTube comments" in Google My Activity deletes the comment on YouTube (public sources disagree).',
      'Legal review of automating Google My Activity for a commercial product (Google Terms of Service, YouTube Terms of Service).',
      'Live-verify the page structure selectors (they are based on public reports and fixtures, not on a test account).',
    ],
  },
  archiveDisclaimer:
    'Deleting YouTube comments does not necessarily remove their original contents from third-party archives, backups, screenshots, replies quoting you, creator notifications or e-mails, moderation records or other historical sources.',
};
