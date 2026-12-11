import type { PlatformDescriptor } from '@ss98/shared-types';

export const BSKY_ORIGIN = 'https://bsky.app';
export const BSKY_HOME_URL = `${BSKY_ORIGIN}/`;
export const BSKY_HOST_PERMISSIONS = ['https://bsky.app/*'];
export const PUBLIC_APPVIEW = 'https://public.api.bsky.app';
export const PLC_DIRECTORY = 'https://plc.directory';

export function postUrl(did: string, rkey: string): string {
  return `${BSKY_ORIGIN}/profile/${did}/post/${rkey}`;
}

export const blueskyDescriptor: PlatformDescriptor = {
  id: 'bluesky',
  name: 'Bluesky',
  iconId: 'bluesky',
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
    // Bluesky only allows editing for a short time after posting; scrambling is not offered.
    edit: 'unsupported',
    verify: 'supported',
  },
  operations: ['delete'],
  filterFields: ['score', 'length'],
  columns: [
    { id: 'preview', label: 'Text', width: 330 },
    { id: 'date', label: 'Date', width: 128 },
    { id: 'context', label: 'In reply to', width: 140 },
    { id: 'kind', label: 'Type', width: 64 },
    { id: 'score', label: 'Likes', width: 56 },
    { id: 'status', label: 'Status', width: 140 },
  ],
  contextLabel: 'In reply to',
  integration: {
    method: 'AT Protocol public API for reading and verifying; your signed-in bsky.app window for deleting',
    summary:
      'Social Scrubber 98 reads every post and reply in your Bluesky repository through the official, public AT Protocol API, so the list is complete. It deletes each one in a bsky.app window where you are signed in, using Bluesky\'s own "… → Delete post → Delete" buttons. No password, app password or token is stored.',
    startUrl: BSKY_HOME_URL,
    hostPermissions: BSKY_HOST_PERMISSIONS,
    verification: 'After each deletion your repository is checked through the AT Protocol API (com.atproto.repo.getRecord); the post must be gone.',
    requiresVisiblePage: true,
  },
  pacing: { minimumIntervalMs: 2000, defaultIntervalMs: 3000 },
  limitations: [
    'Keep the bsky.app window visible while deleting: menus and dialogs may not open in hidden tabs.',
    'Reading uses public data: your posts are public on Bluesky, so no sign-in is needed to list them. Deleting needs you to be signed in to bsky.app as the same account.',
    'Reposts and likes are separate records and are not deleted yet.',
    'Deleting a post removes it from your repository. Other apps, quote posts, screenshots and third-party archives of the network may still hold copies.',
    'Accounts on self-hosted servers (PDS) are supported when their server is reachable from your browser.',
  ],
  compliance: {
    status: 'personal_use_unreviewed',
    notes:
      'Your public posts are read through Bluesky\'s documented public API, and deletion uses Bluesky\'s own Delete post button in your signed-in bsky.app window. This is not endorsed by Bluesky; you decide how you use it.',
    releaseBlockers: [
      'Re-check the bsky.app markers (postThreadItem-by-…, postDropdownBtn, postDropdownDeleteBtn, confirmBtn) whenever the Bluesky web app changes.',
      'Optional: host an OAuth client-metadata file to switch deletion to the API.',
    ],
  },
  archiveDisclaimer:
    'Deleting Bluesky posts and replies removes them from your repository, but copies may remain with other apps and relays on the network, in quote posts, screenshots, notification e-mails and third-party archives.',
};
