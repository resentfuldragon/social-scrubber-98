import type { AppSettings } from '@ss98/shared-types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

export function formatDate(iso: string | null | undefined, fmt: AppSettings['general']['dateFormat'], withTime = true): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = withTime ? ` ${pad(d.getHours())}:${pad(d.getMinutes())}` : '';
  switch (fmt) {
    case 'us':
      return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}${time}`;
    case 'eu':
      return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}${time}`;
    case 'long':
      return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}${time}`;
    default:
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}${time}`;
  }
}

export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return 'Calculating…';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} second${s === 1 ? '' : 's'}`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ${s % 60 ? `${s % 60} s` : ''}`.trim();
  const h = Math.floor(m / 60);
  return `${h} hour${h === 1 ? '' : 's'} ${m % 60} minute${m % 60 === 1 ? '' : 's'}`;
}

export function countdown(untilIso: string): string {
  const ms = Date.parse(untilIso) - Date.now();
  return formatDuration(Math.max(0, ms));
}

export function plural(n: number, word: string): string {
  return `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
}

export function todayStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
