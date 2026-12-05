import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, jsonData, toErrorResponse } from '@/lib/api/response';
import type { ClerkSession } from '@/lib/auth';
import { requireAdmin, type AdminAccessDeps } from '@/server/admin/admin-access';
import { InMemoryAdminAuditStore } from '@/server/admin/testing/in-memory-admin-audit-store';
import { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import { invokeAdminRead, type AdminReadHandler } from './invoke-admin-read';

// `connection()` needs a Next.js request scope; here it only records that it ran.
const calls: string[] = [];
vi.mock('next/server', () => ({
  connection: vi.fn(async () => {
    calls.push('connection');
  }),
}));

describe('invokeAdminRead', () => {
  let session: ClerkSession | null;
  let deps: AdminAccessDeps;

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const users = new InMemoryUserStore();
    users.seed({ clerkUserId: 'user_admin', role: 'ADMIN', status: 'ACTIVE' });
    users.seed({ clerkUserId: 'user_customer' });
    session = { userId: 'user_admin', sessionId: 'sess_1' };
    deps = {
      store: users,
      audit: new InMemoryAdminAuditStore(),
      // Stands in for Clerk's auth(): identity comes from the ambient session, never the Request.
      requireSession: async () => {
        if (session === null) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
        return session;
      },
    };
  });

  /** A handler written like the real ones: requireAdmin first, then input, then the envelope. */
  function guardedHandler(): AdminReadHandler & { seen: { url: string; params: Record<string, string>; headers: Headers }[] } {
    const seen: { url: string; params: Record<string, string>; headers: Headers }[] = [];
    const handler = async (request: Request, context: { params: Promise<Record<string, string>> }) => {
      try {
        await requireAdmin(deps);
        const params = await context.params;
        seen.push({ url: request.url, params, headers: request.headers });
        return jsonData({ total: 3, query: Object.fromEntries(new URL(request.url).searchParams), params });
      } catch (error) {
        return toErrorResponse(error, 'GET /api/admin/test');
      }
    };
    return Object.assign(handler, { seen });
  }

  it('returns the handler data for an administrator, passing query and params through', async () => {
    const handler = guardedHandler();
    const result = await invokeAdminRead(handler, {
      path: '/api/admin/kyc/app_1',
      query: { status: 'PENDING', page: 2, q: '', sort: undefined },
      params: { applicationId: 'app_1' },
    });
    expect(result).toEqual({ ok: true, data: { total: 3, query: { status: 'PENDING', page: '2' }, params: { applicationId: 'app_1' } } });
  });

  it('sends no cookies, credentials or body to the handler', async () => {
    const handler = guardedHandler();
    await invokeAdminRead(handler, { path: '/api/admin/kyc' });
    const [call] = handler.seen;
    expect([...call.headers.keys()]).toEqual([]);
  });

  it('is refused by requireAdmin for a customer, with the API error envelope', async () => {
    session = { userId: 'user_customer', sessionId: 'sess_2' };
    const handler = guardedHandler();
    const result = await invokeAdminRead(handler, { path: '/api/admin/kyc' });
    expect(result).toEqual({ ok: false, error: { status: 403, code: 'ADMIN_REQUIRED', message: 'Administrator access is required.' } });
    expect(handler.seen).toEqual([]);
  });

  it('is refused when signed out', async () => {
    session = null;
    const result = await invokeAdminRead(guardedHandler(), { path: '/api/admin/kyc' });
    expect(result).toMatchObject({ ok: false, error: { status: 401, code: 'UNAUTHENTICATED' } });
  });

  it('carries validation details', async () => {
    const handler: AdminReadHandler = async () => toErrorResponse(new ApiError(422, 'VALIDATION_FAILED', 'Some fields are invalid.', { fieldErrors: { page: ['Too big'] } }), 'x');
    const result = await invokeAdminRead(handler, { path: '/api/admin/kyc' });
    expect(result).toEqual({
      ok: false,
      error: { status: 422, code: 'VALIDATION_FAILED', message: 'Some fields are invalid.', details: { fieldErrors: { page: ['Too big'] } } },
    });
  });

  it('reports a non-JSON response as unexpected', async () => {
    const handler: AdminReadHandler = async () => new Response('<html>', { status: 502 });
    const result = await invokeAdminRead(handler, { path: '/api/admin/kyc' });
    expect(result).toMatchObject({ ok: false, error: { status: 502, code: 'UNEXPECTED_RESPONSE' } });
  });

  it('marks the read as request-time before the handler touches any data', async () => {
    calls.length = 0;
    const handler: AdminReadHandler = async () => {
      calls.push('handler');
      return jsonData({ ok: true });
    };
    await invokeAdminRead(handler, { path: '/api/admin/kyc' });
    expect(calls).toEqual(['connection', 'handler']);
  });

  it('only serves admin API paths', async () => {
    await expect(invokeAdminRead(guardedHandler(), { path: '/api/wallet/me' })).rejects.toThrow(/admin API paths/);
  });
});
