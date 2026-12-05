import { describe, expect, it } from 'vitest';
import { saleWindowLabel } from './package-labels';

describe('saleWindowLabel', () => {
  it('describes open, bounded and half-open windows in IST', () => {
    expect(saleWindowLabel(null, null)).toBe('No time limit');
    expect(saleWindowLabel('2027-01-01T00:00:00Z', null)).toBe('From 01 Jan 2027, 05:30 IST');
    expect(saleWindowLabel(null, '2027-01-01T00:00:00Z')).toBe('Until 01 Jan 2027, 05:30 IST');
    expect(saleWindowLabel('2027-01-01T00:00:00Z', '2027-02-01T00:00:00Z')).toBe('01 Jan 2027, 05:30 IST – 01 Feb 2027, 05:30 IST');
  });
});
