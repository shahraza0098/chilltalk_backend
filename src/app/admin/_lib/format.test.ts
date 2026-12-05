import { describe, expect, it } from 'vitest';
import { formatBps, formatCoins, formatCount, formatDate, formatDateTime, formatDuration, formatPaise, formatRelative, humanizeEnum } from './format';

describe('console formatting', () => {
  it('formats paise as INR with Indian digit grouping', () => {
    expect(formatPaise(123450)).toBe('₹1,234.50');
    expect(formatPaise(12345678900)).toBe('₹12,34,56,789.00');
    expect(formatPaise('500')).toBe('₹5.00');
    expect(formatPaise(-2500)).toBe('-₹25.00');
    expect(formatPaise(null)).toBe('—');
    expect(formatPaise('abc')).toBe('—');
  });

  it('formats coins with singular and plural', () => {
    expect(formatCoins(1)).toBe('1 coin');
    expect(formatCoins(150000)).toBe('1,50,000 coins');
    expect(formatCoins(-1)).toBe('-1 coin');
    expect(formatCoins(undefined)).toBe('—');
  });

  it('formats counts', () => {
    expect(formatCount(1234)).toBe('1,234');
    expect(formatCount(null)).toBe('—');
  });

  it('shows timestamps in IST whatever the server time zone', () => {
    expect(formatDateTime('2026-12-04T12:35:00.000Z')).toBe('04 Dec 2026, 18:05 IST');
    expect(formatDate('2026-12-04T20:00:00.000Z')).toBe('05 Dec 2026');
    expect(formatDateTime('not a date')).toBe('—');
  });

  it('describes recent times relatively', () => {
    const now = new Date('2026-12-04T12:00:00.000Z');
    expect(formatRelative('2026-12-04T11:59:30.000Z', now)).toBe('just now');
    expect(formatRelative('2026-12-04T11:15:00.000Z', now)).toBe('45 min ago');
    expect(formatRelative('2026-12-04T07:00:00.000Z', now)).toBe('5 h ago');
    expect(formatRelative('2026-12-03T12:00:00.000Z', now)).toBe('1 day ago');
    expect(formatRelative('2026-11-01T12:00:00.000Z', now)).toBe('01 Nov 2026');
  });

  it('humanizes enum values', () => {
    expect(humanizeEnum('RESUBMISSION_REQUIRED')).toBe('Resubmission required');
    expect(humanizeEnum('PENDING')).toBe('Pending');
    expect(humanizeEnum(null)).toBe('—');
  });

  it('formats call time', () => {
    expect(formatDuration(45)).toBe('45 s');
    expect(formatDuration(720)).toBe('12 min');
    expect(formatDuration(7500)).toBe('2 h 05 min');
    expect(formatDuration(-1)).toBe('—');
    expect(formatDuration(null)).toBe('—');
  });

  it('formats basis points as a percentage', () => {
    expect(formatBps(2000)).toBe('20.00%');
    expect(formatBps(1)).toBe('0.01%');
    expect(formatBps(null)).toBe('—');
  });
});
