import { describe, expect, it } from 'vitest';
import { auditQuerySchema } from '@/server/admin-directory/directory';
import { AUDIT_CATEGORY_FILTERS, auditActionLabel, auditEntityHref, auditFieldLabel, categoryLabel, formatAuditValue } from './audit-labels';

describe('audit labels', () => {
  it('only offers categories the endpoint accepts', () => {
    for (const o of AUDIT_CATEGORY_FILTERS) expect(auditQuerySchema.safeParse(o.value ? { category: o.value } : {}).success).toBe(true);
  });

  it('names actions, categories and fields', () => {
    expect(auditActionLabel('PRICING_UPDATED')).toBe('Pricing version created');
    expect(auditActionLabel('HOST_APPLICATION_APPROVED')).toBe('Host application approved');
    expect(categoryLabel('ACCESS')).toBe('Admin access');
    expect(auditFieldLabel('amountPaise')).toBe('Amount');
    expect(auditFieldLabel('ordersCancelled')).toBe('Orders cancelled');
  });

  it('links entities to their console pages', () => {
    expect(auditEntityHref('HostProfile', 'h1')).toBe('/admin/hosts/h1');
    expect(auditEntityHref('CoinWallet', 'u1')).toBe('/admin/wallets?userId=u1');
    expect(auditEntityHref('PaymentOrder', 'reconciliation')).toBe('/admin/reconciliation');
    expect(auditEntityHref('HostKycApplication', 'k1')).toBe('/admin/kyc/k1');
    expect(auditEntityHref('Unknown', 'x')).toBeNull();
  });

  it('formats stored values for display only', () => {
    expect(formatAuditValue('amountPaise', 5000)).toBe('₹50.00');
    expect(formatAuditValue('platformCommissionBps', 3000)).toBe('30.00%');
    expect(formatAuditValue('status', 'PENDING_REVIEW')).toBe('Pending review');
    expect(formatAuditValue('isApproved', true)).toBe('Yes');
    expect(formatAuditValue('documentTypes', ['IDENTITY_DOCUMENT_FRONT'])).toBe('IDENTITY_DOCUMENT_FRONT');
    expect(formatAuditValue('reason', null)).toBe('—');
    expect(formatAuditValue('coins', 25)).toBe('25');
  });
});
