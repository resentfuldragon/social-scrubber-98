/**
 * Parsing of the English date group headers and time labels shown by Google
 * My Activity ("Today", "Yesterday", "Nov 20", "November 20, 2023", "10:15 AM").
 * Anything unrecognised yields null so the UI can show "unavailable".
 */

const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5,
  jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export interface YMD {
  y: number;
  m: number;
  d: number;
}

export function parseDateLabel(raw: string, now: Date): YMD | null {
  const label = raw.replace(/\s+/g, ' ').trim().toLowerCase().replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*,\s*/, '');
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const fromDate = (dt: Date): YMD => ({ y: dt.getFullYear(), m: dt.getMonth(), d: dt.getDate() });
  if (label === 'today') return fromDate(base);
  if (label === 'yesterday') return fromDate(new Date(base.getTime() - 86_400_000));
  const wd = WEEKDAYS.indexOf(label);
  if (wd >= 0) {
    const diff = (base.getDay() - wd + 7) % 7 || 7;
    return fromDate(new Date(base.getFullYear(), base.getMonth(), base.getDate() - diff));
  }
  // "nov 20", "november 20, 2023", "20 nov 2023"
  let m = /^([a-z]+)\.? (\d{1,2})(?:, (\d{4}))?$/.exec(label);
  let month: number | undefined;
  let day: number;
  let year: number | null;
  if (m) {
    month = MONTHS[m[1]!];
    day = Number(m[2]);
    year = m[3] ? Number(m[3]) : null;
  } else {
    m = /^(\d{1,2}) ([a-z]+)\.?(?: (\d{4}))?$/.exec(label);
    if (!m) return null;
    month = MONTHS[m[2]!];
    day = Number(m[1]);
    year = m[3] ? Number(m[3]) : null;
  }
  if (month === undefined || day < 1 || day > 31) return null;
  if (year === null) {
    year = now.getFullYear();
    // A label without a year in the future refers to last year.
    if (new Date(year, month, day).getTime() > base.getTime() + 86_400_000) year -= 1;
  }
  const check = new Date(year, month, day);
  if (check.getMonth() !== month) return null;
  return { y: year, m: month, d: day };
}

export function parseTimeLabel(raw: string): { h: number; min: number } | null {
  const m = /\b(\d{1,2}):(\d{2})(?:\s?([ap])\.?m\.?)?/i.exec(raw);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  if (min > 59) return null;
  const ap = m[3]?.toLowerCase();
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap === 'p' && h !== 12) h += 12;
    if (ap === 'a' && h === 12) h = 0;
  } else if (h > 23) return null;
  return { h, min };
}

export function combineDateTime(date: YMD | null, time: { h: number; min: number } | null): string | null {
  if (!date) return null;
  return new Date(date.y, date.m, date.d, time?.h ?? 0, time?.min ?? 0).toISOString();
}
