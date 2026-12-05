import { describe, expect, it } from 'vitest';
import { adminSignInPath, isAdminConsolePath, isAdminSignInPath, safeAdminReturnPath } from './console-paths';

describe('console paths', () => {
  it('recognises console pages', () => {
    for (const path of ['/admin', '/admin/', '/admin/kyc', '/admin/payments/o_1']) expect(isAdminConsolePath(path)).toBe(true);
  });

  it('excludes the sign-in page and its sub-steps, so they never redirect to sign-in', () => {
    for (const path of ['/admin/sign-in', '/admin/sign-in/', '/admin/sign-in/factor-one', '/admin/sign-in/sso-callback']) {
      expect(isAdminSignInPath(path)).toBe(true);
      expect(isAdminConsolePath(path)).toBe(false);
    }
  });

  it('does not treat lookalike paths as console or sign-in pages', () => {
    for (const path of ['/administrator', '/adminx', '/api/admin/kyc', '/', '/admin-sign-in']) expect(isAdminConsolePath(path)).toBe(false);
    expect(isAdminSignInPath('/admin/sign-inx')).toBe(false);
    expect(isAdminConsolePath('/admin/sign-inx')).toBe(true);
  });
});

describe('safeAdminReturnPath', () => {
  it('keeps a console path and its query', () => {
    expect(safeAdminReturnPath('/admin/kyc?status=PENDING&page=2')).toBe('/admin/kyc?status=PENDING&page=2');
  });

  it.each([
    undefined,
    null,
    42,
    '',
    'https://evil.example/admin',
    '//evil.example/admin',
    '/\\evil.example',
    '\\\\evil.example',
    'admin/kyc',
    '/api/admin/kyc',
    '/',
    '/admin/sign-in',
    '/admin/sign-in?redirect_url=/admin',
    '/admin\n/kyc',
    'javascript:alert(1)',
    `/admin/${'a'.repeat(600)}`,
  ])('falls back to the console home for %j', (value) => {
    expect(safeAdminReturnPath(value)).toBe('/admin');
  });

  it('normalises dot segments before checking the destination', () => {
    expect(safeAdminReturnPath('/admin/../api/admin/kyc')).toBe('/admin');
    expect(safeAdminReturnPath('/admin/./kyc')).toBe('/admin/kyc');
  });
});

describe('adminSignInPath', () => {
  it('carries a safe return path', () => {
    expect(adminSignInPath('/admin/kyc?page=2')).toBe('/admin/sign-in?redirect_url=%2Fadmin%2Fkyc%3Fpage%3D2');
  });

  it('omits the parameter for the home page or an unsafe target', () => {
    expect(adminSignInPath('/admin')).toBe('/admin/sign-in');
    expect(adminSignInPath('https://evil.example')).toBe('/admin/sign-in');
    expect(adminSignInPath()).toBe('/admin/sign-in');
  });
});
