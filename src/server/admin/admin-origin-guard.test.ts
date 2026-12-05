import { describe, expect, it } from 'vitest';
import { checkAdminMutationOrigin, isAdminApiPath, parseAllowedOrigins, type OriginCheckInput } from './admin-origin-guard';

const ORIGIN = 'http://localhost:3000';

function check(overrides: Partial<Omit<OriginCheckInput, 'headers'>> & { headers?: Record<string, string> } = {}) {
  const { headers, ...rest } = overrides;
  return checkAdminMutationOrigin({
    method: 'POST',
    pathname: '/api/admin/kyc/app_1/approve',
    headers: new Headers({ host: 'localhost:3000', origin: ORIGIN, 'sec-fetch-site': 'same-origin', ...headers }),
    ...rest,
  });
}

function withoutHeader(name: string, method = 'POST') {
  const headers = new Headers({ host: 'localhost:3000', origin: ORIGIN, 'sec-fetch-site': 'same-origin' });
  headers.delete(name);
  return checkAdminMutationOrigin({ method, pathname: '/api/admin/pricing', headers });
}

describe('isAdminApiPath', () => {
  it.each([
    '/api/admin',
    '/api/admin/kyc',
    '/api/admin/payments/orders/o_1/refunds',
    '/API/Admin/kyc',
    '//api//admin/kyc',
    '/api/%61dmin/kyc',
    '/api%2Fadmin/kyc',
    '/api\\admin/kyc',
  ])('matches %s', (path) => expect(isAdminApiPath(path)).toBe(true));

  it.each(['/api/administrator', '/api/hosts/me', '/admin', '/admin/kyc', '/api/webhooks/clerk', '/'])('does not match %s', (path) =>
    expect(isAdminApiPath(path)).toBe(false),
  );

  it('fails closed on a path that cannot be decoded', () => {
    expect(isAdminApiPath('/api/%E0%A4%A')).toBe(true);
  });
});

describe('checkAdminMutationOrigin', () => {
  it('allows a same-origin browser mutation', () => {
    expect(check()).toEqual({ ok: true });
  });

  it.each(['GET', 'HEAD', 'OPTIONS', 'get'])('never blocks safe method %s, whatever the origin', (method) => {
    expect(check({ method, headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } })).toEqual({ ok: true });
  });

  it.each(['POST', 'PATCH', 'PUT', 'DELETE'])('guards %s', (method) => {
    expect(check({ method, headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } }).ok).toBe(false);
  });

  it('does not touch non-admin routes (mobile and webhook APIs are unaffected)', () => {
    for (const pathname of ['/api/payments/orders', '/api/webhooks/clerk', '/api/hosts/apply', '/api/internal/calls/sweep']) {
      expect(check({ pathname, headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } })).toEqual({ ok: true });
    }
  });

  it('lets Bearer-authenticated requests through to requireAdmin', () => {
    const headers = new Headers({ host: 'localhost:3000', authorization: 'Bearer token' });
    expect(checkAdminMutationOrigin({ method: 'POST', pathname: '/api/admin/pricing', headers })).toEqual({ ok: true });
  });

  it('rejects a cross-site fetch', () => {
    expect(check({ headers: { 'sec-fetch-site': 'cross-site' } })).toEqual({ ok: false, reason: 'CROSS_SITE_FETCH' });
  });

  it('rejects a same-site (sibling subdomain) fetch', () => {
    expect(check({ headers: { 'sec-fetch-site': 'same-site' } })).toEqual({ ok: false, reason: 'CROSS_SITE_FETCH' });
  });

  it('rejects a user-initiated (none) fetch site for mutations', () => {
    expect(check({ headers: { 'sec-fetch-site': 'none' } })).toEqual({ ok: false, reason: 'CROSS_SITE_FETCH' });
  });

  it('rejects a cookie-authenticated mutation with no Origin', () => {
    expect(withoutHeader('origin')).toEqual({ ok: false, reason: 'MISSING_ORIGIN' });
  });

  it('rejects an opaque "null" Origin (sandboxed frames, data: URLs)', () => {
    expect(check({ headers: { origin: 'null' } })).toEqual({ ok: false, reason: 'MISSING_ORIGIN' });
  });

  it('rejects a malformed or non-http Origin', () => {
    expect(check({ headers: { origin: 'not a url' } })).toEqual({ ok: false, reason: 'INVALID_ORIGIN' });
    expect(check({ headers: { origin: 'file://localhost:3000' } })).toEqual({ ok: false, reason: 'INVALID_ORIGIN' });
  });

  it('rejects a foreign Origin when the browser sends no Sec-Fetch-Site', () => {
    const headers = new Headers({ host: 'localhost:3000', origin: 'https://evil.example' });
    expect(checkAdminMutationOrigin({ method: 'POST', pathname: '/api/admin/pricing', headers })).toEqual({ ok: false, reason: 'ORIGIN_MISMATCH' });
  });

  it('accepts an older browser without Sec-Fetch-Site when Origin matches', () => {
    expect(withoutHeader('sec-fetch-site')).toEqual({ ok: true });
  });

  it('rejects a lookalike host or a different port', () => {
    expect(check({ headers: { origin: 'http://localhost:3001' } }).ok).toBe(false);
    expect(check({ headers: { origin: 'http://localhost:3000.evil.example' } }).ok).toBe(false);
  });

  it('matches the forwarded host behind a reverse proxy', () => {
    const headers = { host: 'internal:8080', 'x-forwarded-host': 'admin.chilltalk.example', origin: 'https://admin.chilltalk.example' };
    expect(check({ headers })).toEqual({ ok: true });
  });

  it('accepts an explicitly allowed origin', () => {
    const headers = { host: 'internal:8080', origin: 'https://console.chilltalk.example' };
    expect(check({ headers }).ok).toBe(false);
    expect(check({ headers, allowedOrigins: ['https://console.chilltalk.example'] })).toEqual({ ok: true });
  });

  it('guards the admin API however its path is spelled', () => {
    expect(check({ pathname: '/api/%61dmin/pricing', headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } }).ok).toBe(false);
  });
});

describe('parseAllowedOrigins', () => {
  it('keeps valid http(s) origins in canonical form and drops the rest', () => {
    expect(parseAllowedOrigins(' https://A.example/path , http://b.example:8080,javascript:alert(1),, nonsense ')).toEqual([
      'https://a.example',
      'http://b.example:8080',
    ]);
  });

  it('is empty when unset', () => {
    expect(parseAllowedOrigins(undefined)).toEqual([]);
    expect(parseAllowedOrigins('')).toEqual([]);
  });
});
