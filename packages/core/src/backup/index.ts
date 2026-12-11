import type {
  BackupFormat,
  BackupItem,
  BackupSnapshot,
  ContentItem,
  OperationKind,
  TaskRecord,
} from '@ss98/shared-types';
import { LINK_HOSTS, safeHttpUrl, safeUrl, sanitizeText } from '../util/index.ts';
import { ARCHIVE_SCRIPT, ARCHIVE_STYLE } from './archive-assets.ts';

export interface ExportFile {
  filename: string;
  mime: string;
  content: string;
}

export const BACKUP_DISCLAIMER =
  'This backup preserves a copy of your original posts and comments. It cannot restore deleted comments to their original location, ' +
  'and deleting or overwriting comments does not necessarily remove them from third-party archives, backups, screenshots, ' +
  'moderation records or other historical sources.';

export function toBackupItem(
  item: ContentItem,
  accountName: string,
  latestTask?: TaskRecord,
  selectedOperation: OperationKind | null = null,
): BackupItem {
  return {
    platform: item.platform,
    accountName,
    commentId: item.nativeId,
    contentType: item.contentType,
    title: sanitizeText(item.meta.title ?? null, 500),
    text: sanitizeText(item.text),
    createdAt: item.createdAt,
    createdAtLabel: item.createdAtLabel,
    permalink: safeUrl(item.permalink, LINK_HOSTS),
    videoTitle: sanitizeText(item.meta.videoTitle ?? null, 500),
    videoUrl: safeUrl(item.meta.videoUrl ?? null, LINK_HOSTS),
    channel: sanitizeText(item.meta.channel ?? null, 200),
    subreddit: sanitizeText(item.meta.subreddit ?? null, 100),
    threadTitle: sanitizeText(item.meta.threadTitle ?? null, 500),
    linkUrl: safeHttpUrl(item.meta.linkUrl ?? null),
    replyTo: sanitizeText(item.meta.replyTo ?? null, 100),
    score: typeof item.meta.score === 'number' ? item.meta.score : null,
    isReply: item.meta.isReply ?? (item.contentType === 'reply' ? true : null),
    lifecycle: item.lifecycle,
    selectedOperation: selectedOperation ?? latestTask?.operation ?? null,
    processingStatus: latestTask?.state ?? 'not_processed',
  };
}

function stamp(iso: string): string {
  return iso.slice(0, 19).replace(/[:T]/g, '-');
}

function baseName(s: BackupSnapshot): string {
  return `social-scrubber-98-${s.platform}-backup-${stamp(s.createdAt)}`;
}

export function exportJson(s: BackupSnapshot): ExportFile {
  const doc = {
    format: 'social-scrubber-98-backup',
    formatVersion: 1,
    appVersion: s.appVersion,
    createdAt: s.createdAt,
    label: s.label,
    platform: s.platform,
    accountName: s.accountName,
    itemCount: s.items.length,
    notice: BACKUP_DISCLAIMER,
    items: s.items,
  };
  return { filename: `${baseName(s)}.json`, mime: 'application/json', content: JSON.stringify(doc, null, 2) };
}

const CSV_COLUMNS: (keyof BackupItem)[] = [
  'platform',
  'accountName',
  'commentId',
  'contentType',
  'createdAt',
  'createdAtLabel',
  'title',
  'subreddit',
  'threadTitle',
  'videoTitle',
  'videoUrl',
  'channel',
  'linkUrl',
  'replyTo',
  'score',
  'isReply',
  'permalink',
  'lifecycle',
  'selectedOperation',
  'processingStatus',
  'text',
];

/** RFC 4180 quoting plus protection against spreadsheet formula injection. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function exportCsv(s: BackupSnapshot): ExportFile {
  const lines = [CSV_COLUMNS.join(',')];
  for (const item of s.items) lines.push(CSV_COLUMNS.map((c) => csvCell(item[c])).join(','));
  // BOM so spreadsheet applications detect UTF-8.
  return { filename: `${baseName(s)}.csv`, mime: 'text/csv', content: `\uFEFF${lines.join('\r\n')}\r\n` };
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** JSON that is safe to embed inside a <script type="application/json"> element. */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Self-contained offline HTML archive in the Windows 98 design language.
 * Comment content is never interpolated into markup: it is embedded as
 * escaped JSON and rendered with textContent by the archive's own script.
 */
export function exportHtml(s: BackupSnapshot): ExportFile {
  const data = {
    createdAt: s.createdAt,
    label: s.label,
    platform: s.platform,
    accountName: s.accountName,
    appVersion: s.appVersion,
    notice: BACKUP_DISCLAIMER,
    items: s.items,
  };
  const title = `Social Scrubber 98 Archive - ${s.platform} - ${s.accountName}`;
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${ARCHIVE_STYLE}</style>
</head>
<body>
<noscript><p class="noscript">This archive needs JavaScript to display its search interface. The raw data is also available in the JSON and CSV exports.</p></noscript>
<script type="application/json" id="ss98-data">${jsonForScript(data)}</script>
<script>${ARCHIVE_SCRIPT}</script>
</body>
</html>
`;
  return { filename: `${baseName(s)}.html`, mime: 'text/html', content: html };
}

export function exportSnapshot(s: BackupSnapshot, format: BackupFormat): ExportFile {
  switch (format) {
    case 'json':
      return exportJson(s);
    case 'csv':
      return exportCsv(s);
    case 'html':
      return exportHtml(s);
  }
}
