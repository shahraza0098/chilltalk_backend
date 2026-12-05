/**
 * Display formatting for the console. Money is stored in paise and coins as integers; the console
 * shows INR and IST (the business's currency and time zone) regardless of the viewer's locale.
 */

const TIME_ZONE = 'Asia/Kolkata';

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const integer = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const dateTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: TIME_ZONE,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const dateOnly = new Intl.DateTimeFormat('en-IN', { timeZone: TIME_ZONE, day: '2-digit', month: 'short', year: 'numeric' });

const DASH = '—';

/** ₹1,234.50 from 123450 paise. Accepts numbers or numeric strings (BigInt values arrive as either). */
export function formatPaise(paise: number | string | null | undefined): string {
  const value = toNumber(paise);
  return value === null ? DASH : inr.format(value / 100);
}

/** 1,234 coins. */
export function formatCoins(coins: number | string | null | undefined): string {
  const value = toNumber(coins);
  return value === null ? DASH : `${integer.format(value)} ${Math.abs(value) === 1 ? 'coin' : 'coins'}`;
}

export function formatCount(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? DASH : integer.format(value);
}

/** 04 Dec 2026, 18:05 IST. */
export function formatDateTime(value: string | Date | null | undefined): string {
  const date = toDate(value);
  return date === null ? DASH : `${dateTime.format(date)} IST`;
}

export function formatDate(value: string | Date | null | undefined): string {
  const date = toDate(value);
  return date === null ? DASH : dateOnly.format(date);
}

/** "3 min ago", "2 days ago"; falls back to the date after a week. */
export function formatRelative(value: string | Date | null | undefined, now: Date = new Date()): string {
  const date = toDate(value);
  if (date === null) return DASH;
  const seconds = Math.round((now.getTime() - date.getTime()) / 1000);
  if (seconds < 0) return formatDateTime(date);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
  return formatDate(date);
}

/** Basis points as a percentage for display: 2000 → "20.00%". */
export function formatBps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return DASH;
  return `${(bps / 100).toFixed(2)}%`;
}

/** Call time: "45 s", "12 min", "2 h 05 min". */
export function formatDuration(totalSeconds: number | null | undefined): string {
  if (totalSeconds === null || totalSeconds === undefined || !Number.isFinite(totalSeconds) || totalSeconds < 0) return DASH;
  const seconds = Math.floor(totalSeconds);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${String(minutes % 60).padStart(2, '0')} min`;
}

/** SCREAMING_SNAKE enum values as sentence case: RESUBMISSION_REQUIRED → "Resubmission required". */
export function humanizeEnum(value: string | null | undefined): string {
  if (!value) return DASH;
  const words = value.toLowerCase().split('_').filter(Boolean).join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function toDate(value: string | Date | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
