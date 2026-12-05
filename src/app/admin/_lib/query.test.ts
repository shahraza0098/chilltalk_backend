import { describe, expect, it } from 'vitest';
import { firstParam, hrefWith, pickParams } from './query';

describe('query helpers', () => {
  it('reads the first non-blank value', () => {
    expect(firstParam({ status: ['PENDING', 'APPROVED'] }, 'status')).toBe('PENDING');
    expect(firstParam({ q: '  asha ' }, 'q')).toBe('asha');
    expect(firstParam({ q: '   ' }, 'q')).toBeUndefined();
    expect(firstParam({}, 'q')).toBeUndefined();
  });

  it('picks known keys only', () => {
    expect(pickParams({ status: 'ALL', q: '', page: '3', evil: 'x' }, ['status', 'q', 'page'])).toEqual({ status: 'ALL', page: '3' });
  });

  it('resets the page when a filter changes', () => {
    expect(hrefWith('/admin/kyc', { status: 'PENDING', page: '4' }, { status: 'APPROVED' })).toBe('/admin/kyc?status=APPROVED');
  });

  it('changes the page and keeps filters', () => {
    expect(hrefWith('/admin/kyc', { status: 'PENDING', q: 'asha' }, { page: 2 })).toBe('/admin/kyc?status=PENDING&q=asha&page=2');
  });

  it('drops page 1 and removed keys', () => {
    expect(hrefWith('/admin/kyc', { status: 'PENDING', page: '2' }, { page: 1 })).toBe('/admin/kyc?status=PENDING');
    expect(hrefWith('/admin/kyc', { status: 'PENDING' }, { status: null })).toBe('/admin/kyc');
  });

  it('encodes values', () => {
    expect(hrefWith('/admin/kyc', {}, { q: 'a&b=c' })).toBe('/admin/kyc?q=a%26b%3Dc');
  });
});
