import type { PlatformDescriptor } from '@ss98/shared-types';

export const X_ORIGIN = 'https://x.com';
export const X_HOME_URL = `${X_ORIGIN}/home`;
export const X_HOST_PERMISSIONS = ['https://x.com/*'];

export function profileRepliesUrl(handle: string): string {
  return `${X_ORIGIN}/${encodeURIComponent(handle)}/with_replies`;
}

export function statusUrl(handle: string, id: string): string {
  return `${X_ORIGIN}/${encodeURIComponent(handle)}/status/${id}`;
}

export const xDescriptor: PlatformDescriptor = {
  id: 'x',
  name: 'X',
  iconId: 'x',
  contentTypes: ['post', 'reply'],
  targets: [
    { id: 'posts', label: 'Posts', contentTypes: ['post'] },
    { id: 'comments', label: 'Comments (replies)', contentTypes: ['reply'] },
  ],
  capabilities: {
    checkAuth: 'supported',
    identifyAccount: 'supported',
    scan: 'supported',
    delete: 'supported',
    // Scrambling is intentionally not offered for X.
    edit: 'disabled',
    verify: 'supported',
  },
  operations: ['delete'],
  filterFields: ['score', 'length'],
  columns: [
    { id: 'preview', label: 'Text', width: 330 },
    { id: 'date', label: 'Date', width: 128 },
    { id: 'context', label: 'In reply to', width: 130 },
    { id: 'kind', label: 'Type', width: 64 },
    { id: 'score', label: 'Likes', width: 56 },
    { id: 'status', label: 'Status', width: 140 },
  ],
  contextLabel: 'In reply to',
  integration: {
    method: 'x.com page automation in your signed-in browser',
    summary:
      'Social Scrubber 98 opens x.com in a separate window, reads your "Posts & replies" timeline, and deletes each item from its own page using X\'s own "More → Delete → Delete" buttons, exactly as you would by hand. No API key or paid X API plan is used.',
    startUrl: X_HOME_URL,
    hostPermissions: X_HOST_PERMISSIONS,
    verification: 'After each deletion the post\'s own page is loaded fresh from X and must show that the post no longer exists.',
    requiresVisiblePage: true,
  },
  pacing: { minimumIntervalMs: 3000, defaultIntervalMs: 5000 },
  limitations: [
    'X only shows your 3,200 most recent posts and replies on your profile ("Posts & replies" tab). Older items cannot be listed from the website; X\'s downloadable data archive contains them.',
    'X\'s display language must be English (Settings › Accessibility, display and languages › Languages) so the Delete menu item can be recognised. A few other languages are also recognised.',
    'Keep the X window visible while scanning or deleting: X stops loading your timeline in hidden tabs.',
    'Replies are recognised by the "Replying to" line or by the other person\'s post shown above them. Replies to your own posts (threads) are counted as posts.',
    'Reposts and likes are not your posts and are not deleted.',
    'X\'s help pages say that deleting many posts in a row can make posts temporarily missing from your profile. Social Scrubber 98 deletes one post at a time with pauses.',
    'Deleting a post does not remove quotes or screenshots other people made, or copies in third-party archives.',
  ],
  compliance: {
    status: 'personal_use_unreviewed',
    notes:
      'The X API is now pay-per-use with no free tier for new developers, so it is not used. This integration automates the user\'s own signed-in x.com pages. It has not been reviewed against X\'s Terms of Service and automation rules for a commercial product.',
    releaseBlockers: [
      'Review X\'s Terms of Service and automation rules for automating a user\'s own deletions in a commercial product.',
      'Live-verify the page markers (data-testid="tweet", "caret", "confirmationSheetConfirm", the Delete menu item) with a test account.',
      'Live-verify reply/post classification on the "Posts & replies" timeline.',
    ],
  },
  archiveDisclaimer:
    'Deleting X posts and replies does not necessarily remove their original contents from quotes, screenshots, third-party archives, search caches, notification e-mails or other historical sources.',
};
