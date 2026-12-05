import { describe, expect, it } from 'vitest';
import { KYC_DOCUMENT_TYPE_NAMES } from '@/server/kyc/kyc-documents';
import {
  adminActorLabel,
  adminHistoryEntries,
  applicationGapLabel,
  documentTypeLabel,
  formatBytes,
  HOST_STATUS_FILTERS,
  KYC_STATUS_FILTERS,
  kycHistoryEntries,
  monetizationGapLabel,
  monetizationRequirementChecks,
  MONETIZATION_STATUS_FILTERS,
  qualificationPercent,
} from './review-labels';
import { hostListQuerySchema } from '@/server/host-review/host-review';
import { listQuerySchema as kycListQuerySchema } from '@/server/kyc/kyc-admin';
import { monetizationListQuerySchema } from '@/server/monetization/monetization';

describe('status filters', () => {
  it('only offer values the list endpoints accept', () => {
    for (const option of HOST_STATUS_FILTERS) expect(hostListQuerySchema.safeParse(option.value ? { status: option.value } : {}).success).toBe(true);
    for (const option of KYC_STATUS_FILTERS) expect(kycListQuerySchema.safeParse(option.value ? { status: option.value } : {}).success).toBe(true);
    for (const option of MONETIZATION_STATUS_FILTERS) {
      expect(monetizationListQuerySchema.safeParse(option.value ? { status: option.value } : {}).success).toBe(true);
    }
  });
});

describe('labels', () => {
  it('names every KYC document type', () => {
    for (const type of KYC_DOCUMENT_TYPE_NAMES) expect(documentTypeLabel(type)).not.toMatch(/_/);
  });

  it('explains known gaps and falls back to readable text for new ones', () => {
    expect(applicationGapLabel('MINIMUM_AGE')).toBe('The applicant is under the minimum age.');
    expect(monetizationGapLabel('KYC_NOT_APPROVED')).toBe('Identity verification (KYC) is not approved.');
    expect(monetizationGapLabel('SOMETHING_NEW')).toBe('Something new');
  });

  it('formats sizes and progress', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(1.5 * 1024 * 1024)).toBe('1.5 MB');
    expect(formatBytes(null)).toBe('—');
    expect(qualificationPercent(1800, 3600)).toBe(50);
    expect(qualificationPercent(9999, 3600)).toBe(100);
    expect(qualificationPercent(10, 0)).toBe(0);
  });

  it('shortens administrator ids', () => {
    expect(adminActorLabel(null)).toBe('System');
    expect(adminActorLabel('abc')).toBe('Administrator abc');
    expect(adminActorLabel('cm0123456789abcdef')).toBe('Administrator cm012345…');
  });
});

describe('monetizationRequirementChecks', () => {
  it('marks each requirement from the server gaps, keeping unknown gaps as unmet', () => {
    const checks = monetizationRequirementChecks(['KYC_NOT_APPROVED', 'NEW_RULE']);
    expect(checks.filter((c) => !c.ok).map((c) => c.label)).toEqual(['Identity verification (KYC) approved', 'New rule']);
    expect(checks.filter((c) => c.ok)).toHaveLength(4);
    expect(monetizationRequirementChecks([]).every((c) => c.ok)).toBe(true);
  });
});

describe('history', () => {
  it('lists admin audit entries newest first with the status change and reason', () => {
    const entries = adminHistoryEntries([
      { id: 'a1', action: 'HOST_APPLICATION_REOPENED', actorId: 'adm1', oldValues: { status: 'REJECTED' }, newValues: { status: 'UNDER_REVIEW', reason: 'Rejected in error' }, createdAt: '2026-01-01T00:00:00Z' },
      { id: 'a2', action: 'MONETIZATION_ACTIVATED', actorId: 'adm1', oldValues: { status: 'PENDING_REVIEW' }, newValues: { status: 'ACTIVE', completedSeconds: 3660, reason: null }, createdAt: '2026-01-02T00:00:00Z' },
    ]);
    expect(entries.map((e) => e.id)).toEqual(['a2', 'a1']);
    expect(entries[0]).toMatchObject({ action: 'Monetization activated', detail: 'Pending review → Active · Qualified time 1 h 01 min' });
    expect(entries[1]).toMatchObject({ action: 'Application reopened', detail: 'Rejected → Under review · “Rejected in error”' });
  });

  it('describes KYC audit events without document contents', () => {
    const entries = kycHistoryEntries([
      { id: 'k1', action: 'DOCUMENT_ADDED', actorRole: 'HOST', actorUserId: 'u1', documentId: 'd1', reason: null, metadata: { documentType: 'SELFIE_WITH_DOCUMENT', mimeType: 'image/png' }, createdAt: '2026-01-01T00:00:00Z' },
      { id: 'k2', action: 'DOCUMENTS_ACCESSED', actorRole: 'ADMIN', actorUserId: 'adm1', documentId: null, reason: null, metadata: { documentCount: 2, linkedDocumentCount: 1, withheldDocumentCount: 1 }, createdAt: '2026-01-02T00:00:00Z' },
      { id: 'k3', action: 'RESUBMISSION_REQUESTED', actorRole: 'ADMIN', actorUserId: 'adm1', documentId: null, reason: 'The photo is blurred', metadata: { fromStatus: 'PENDING', toStatus: 'RESUBMISSION_REQUIRED', documentTypes: ['IDENTITY_DOCUMENT_FRONT'] }, createdAt: '2026-01-03T00:00:00Z' },
      { id: 'k4', action: 'DOCUMENT_SCAN_CLEAN', actorRole: 'SYSTEM', actorUserId: null, documentId: 'd1', reason: null, metadata: null, createdAt: '2026-01-04T00:00:00Z' },
    ]);
    expect(entries.map((e) => [e.actor, e.action])).toEqual([
      ['System', 'Document passed malware scan'],
      ['Administrator adm1', 'Resubmission requested'],
      ['Administrator adm1', 'Documents opened for review'],
      ['Host', 'Document uploaded'],
    ]);
    expect(entries[1].detail).toBe('Pending → Resubmission required · Identity document (front) · “The photo is blurred”');
    expect(entries[2].detail).toBe('2 documents, 1 viewable');
    expect(entries[3].detail).toBe('Selfie with document');
    expect(entries[0].detail).toBeUndefined();
  });
});
