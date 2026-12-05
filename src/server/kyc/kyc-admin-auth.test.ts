import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, createKycHarness, HOST, json, params, PLAIN_USER, type KycHarness } from './testing/kyc-harness';

describe('admin KYC endpoints: authorization', () => {
  let h: KycHarness;
  let applicationId: string;

  beforeEach(async () => {
    h = createKycHarness();
    await h.submitComplete();
    applicationId = h.kyc.applicationOf(h.hostA.hostId)!.id;
    h.as(ADMIN);
  });

  const at = () => params('applicationId', applicationId);
  const endpoints = () => ({
    list: () => h.admin.list(json('GET')),
    detail: () => h.admin.getOne(json('GET'), at()),
    approve: () => h.admin.approve(json('POST', { expectedVersion: 1 }), at()),
    reject: () => h.admin.reject(json('POST', { expectedVersion: 1, reason: 'Documents could not be verified clearly.' }), at()),
    requestResubmission: () =>
      h.admin.requestResubmission(json('POST', { expectedVersion: 1, reason: 'Please upload a clearer selfie photo.' }), at()),
  });
  const names = ['list', 'detail', 'approve', 'reject', 'requestResubmission'] as const;

  it.each(names)('%s: refuses a non-admin before reading input or touching documents', async (name) => {
    for (const caller of [HOST, PLAIN_USER]) {
      h.as(caller);
      const response = await endpoints()[name]();
      expect(response.status).toBe(403);
      expect((await h.body(response)).error?.code).toBe('ADMIN_REQUIRED');
    }
    expect(h.storage.downloadUrlsIssued).toHaveLength(0);
    expect(h.kyc.applicationOf(h.hostA.hostId)).toMatchObject({ status: 'PENDING', version: 1 });
  });

  it.each(names)('%s: refuses unauthenticated callers', async (name) => {
    h.as(null);
    expect((await endpoints()[name]()).status).toBe(401);
  });

  it('authorizes before parsing the body', async () => {
    h.as(HOST);
    const response = await h.admin.approve(json('POST', '{not json'), at());
    expect((await h.body(response)).error?.code).toBe('ADMIN_REQUIRED');
  });

  it.each(['SUSPENDED', 'BLOCKED'] as const)('refuses a %s admin on every endpoint and records it once', async (status) => {
    h.users.patch(h.adminUser.id, { status });
    for (const call of Object.values(endpoints())) {
      expect((await h.body(await call())).error?.code).toBe('ADMIN_REQUIRED');
    }
    expect(h.storage.downloadUrlsIssued).toHaveLength(0);
    expect(h.kyc.applicationOf(h.hostA.hostId)?.status).toBe('PENDING');
    expect(h.adminAudit.entries).toEqual([
      expect.objectContaining({ action: 'ADMIN_ACCESS_DENIED_RESTRICTED', actorId: h.adminUser.id, newValues: { status, deleted: false } }),
    ]);
  });

  it('refuses a demoted admin on the next request', async () => {
    expect((await endpoints().list()).status).toBe(200);
    h.users.patch(h.adminUser.id, { role: 'CUSTOMER' });
    expect((await h.body(await endpoints().detail())).error?.code).toBe('ADMIN_REQUIRED');
  });

  it('lets an active admin view documents and decide', async () => {
    expect((await endpoints().detail()).status).toBe(200);
    expect(h.storage.downloadUrlsIssued).toHaveLength(2);
    expect((await endpoints().approve()).status).toBe(200);
  });

  it('still forbids reviewing your own KYC', async () => {
    h.users.patch(h.hostA.user.id, { role: 'ADMIN', status: 'ACTIVE' });
    h.as(HOST);
    expect((await h.body(await endpoints().approve())).error?.code).toBe('KYC_SELF_REVIEW_FORBIDDEN');
  });

  it('leaves customer endpoints unaffected', async () => {
    h.as(HOST);
    expect((await h.host.getMe()).status).toBe(200);
    expect(h.adminAudit.entries).toEqual([]);
  });
});
