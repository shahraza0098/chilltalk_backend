import { describe, expect, it } from 'vitest';
import { earningsRangeSchema, hostTotalsQuerySchema } from '@/server/earnings/earnings';
import type { EarningsIssueKind } from '@/server/earnings/earnings-store';
import { earningsRange, ISSUE_KINDS, issueLabel } from './earnings-labels';

const NOW = new Date('2026-12-05T10:00:00Z'); // 15:30 IST on 5 Dec

describe('earningsRange', () => {
  it('uses IST midnight for presets, like the host app', () => {
    expect(earningsRange({}, NOW)).toEqual({ label: 'All time' });
    expect(earningsRange({ range: 'today' }, NOW).from).toBe('2026-12-04T18:30:00.000Z');
    expect(earningsRange({ range: '7d' }, NOW).from).toBe('2026-11-28T18:30:00.000Z');
    expect(earningsRange({ range: '30d' }, NOW).from).toBe('2026-11-05T18:30:00.000Z');
  });

  it('turns inclusive IST days into a [from, to) range', () => {
    const r = earningsRange({ fromDay: '2026-11-24', toDay: '2026-11-24' }, NOW);
    expect([r.from, r.to]).toEqual(['2026-11-23T18:30:00.000Z', '2026-11-24T18:30:00.000Z']);
    expect(earningsRange({ fromDay: '2026-11-24' }, NOW).to).toBeUndefined();
  });

  it('reports invalid custom ranges instead of guessing', () => {
    expect(earningsRange({ fromDay: '2026-12-05', toDay: '2026-12-01' }, NOW).invalid).toMatch(/before/);
    expect(earningsRange({ fromDay: '05-12-2026' }, NOW).invalid).toMatch(/YYYY-MM-DD/);
  });

  it('produces values the earnings endpoints accept', () => {
    for (const input of [{ range: 'today' }, { range: '7d' }, { range: '30d' }, { fromDay: '2026-11-01', toDay: '2026-11-30' }]) {
      const r = earningsRange(input, NOW);
      const query = { ...(r.from ? { from: r.from } : {}), ...(r.to ? { to: r.to } : {}) };
      expect(earningsRangeSchema.safeParse(query).success).toBe(true);
      expect(hostTotalsQuerySchema.safeParse(query).success).toBe(true);
    }
  });
});

describe('issue labels', () => {
  it('names every issue kind the backend reports', () => {
    const kinds: EarningsIssueKind[] = ['EARNING_MISSING', 'EARNING_ON_FREE_CALL', 'EARNING_HOST_MISMATCH', 'EARNING_CHARGES_MISMATCH', 'EARNING_SPLIT_INVALID', 'EARNING_CALL_MISMATCH', 'LEDGER_MISMATCH'];
    expect(ISSUE_KINDS.sort()).toEqual([...kinds].sort());
    expect(issueLabel('LEDGER_MISMATCH')).toBe('Ledger ≠ charges');
  });
});
