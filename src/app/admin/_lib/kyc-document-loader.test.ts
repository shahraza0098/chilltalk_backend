import { describe, expect, it, vi } from 'vitest';
import { MAX_KYC_DOCUMENT_BYTES } from '@/server/kyc/kyc-documents';
import { isAcceptableDocumentLink, isLinkExpired, loadKycDocument, MAX_VIEWABLE_DOCUMENT_BYTES } from './kyc-document-loader';

const LINK = 'https://storage.example.supabase.co/storage/v1/object/sign/host-kyc-documents/h1/IDENTITY_DOCUMENT_FRONT/x.png?token=t';

function respond(body: BodyInit | null, init: ResponseInit & { headers?: Record<string, string> } = {}) {
  return vi.fn(async () => new Response(body, init)) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

describe('loadKycDocument', () => {
  it('fetches without cache, cookies, referrer or redirects, and returns a blob of the recorded type', async () => {
    const fetchImpl = respond(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png', 'content-length': '3' } });
    const result = await loadKycDocument(LINK, 'image/png', fetchImpl);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.blob.type).toBe('image/png');
      expect(result.blob.size).toBe(3);
    }
    expect(fetchImpl).toHaveBeenCalledWith(LINK, expect.objectContaining({ cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' }));
  });

  it('accepts a content type with parameters', async () => {
    const result = await loadKycDocument(LINK, 'application/pdf', respond('pdf', { headers: { 'content-type': 'application/pdf; charset=binary' } }));
    expect(result.ok).toBe(true);
  });

  it('refuses a response whose type differs from the recorded one', async () => {
    const result = await loadKycDocument(LINK, 'image/png', respond('<html>', { headers: { 'content-type': 'text/html' } }));
    expect(result).toEqual({ ok: false, reason: 'UNEXPECTED_TYPE' });
  });

  it('refuses a recorded type the console does not display', async () => {
    const fetchImpl = respond('x', { headers: { 'content-type': 'image/svg+xml' } });
    expect(await loadKycDocument(LINK, 'image/svg+xml', fetchImpl)).toEqual({ ok: false, reason: 'UNEXPECTED_TYPE' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reports an expired or rejected signature', async () => {
    for (const status of [400, 401, 403]) {
      expect(await loadKycDocument(LINK, 'image/png', respond(null, { status }))).toEqual({ ok: false, reason: 'EXPIRED' });
    }
  });

  it('reports other failures as unavailable', async () => {
    expect(await loadKycDocument(LINK, 'image/png', respond(null, { status: 404 }))).toEqual({ ok: false, reason: 'UNAVAILABLE' });
    const offline = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    expect(await loadKycDocument(LINK, 'image/png', offline)).toEqual({ ok: false, reason: 'UNAVAILABLE' });
  });

  it('refuses oversized files by declared and by actual length', async () => {
    const declared = respond('x', { headers: { 'content-type': 'image/png', 'content-length': String(MAX_VIEWABLE_DOCUMENT_BYTES + 1) } });
    expect(await loadKycDocument(LINK, 'image/png', declared)).toEqual({ ok: false, reason: 'TOO_LARGE' });
    const actual = respond(new Uint8Array(MAX_VIEWABLE_DOCUMENT_BYTES + 1), { headers: { 'content-type': 'image/png' } });
    expect(await loadKycDocument(LINK, 'image/png', actual)).toEqual({ ok: false, reason: 'TOO_LARGE' });
  });

  it('never fetches a link that is not HTTPS', async () => {
    const fetchImpl = respond('x', { headers: { 'content-type': 'image/png' } });
    expect(await loadKycDocument('javascript:alert(1)', 'image/png', fetchImpl)).toEqual({ ok: false, reason: 'INVALID_LINK' });
    expect(await loadKycDocument('http://evil.example/x.png', 'image/png', fetchImpl)).toEqual({ ok: false, reason: 'INVALID_LINK' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('caps at the server limit for KYC uploads', () => {
    expect(MAX_VIEWABLE_DOCUMENT_BYTES).toBe(MAX_KYC_DOCUMENT_BYTES);
  });
});

describe('isAcceptableDocumentLink', () => {
  it('allows HTTPS and a local emulator only', () => {
    expect(isAcceptableDocumentLink(LINK)).toBe(true);
    expect(isAcceptableDocumentLink('http://127.0.0.1:54321/storage/v1/object/sign/x')).toBe(true);
    expect(isAcceptableDocumentLink('http://localhost:54321/x')).toBe(true);
    expect(isAcceptableDocumentLink('http://storage.example.com/x')).toBe(false);
    expect(isAcceptableDocumentLink('https://user:pass@storage.example.com/x')).toBe(false);
    expect(isAcceptableDocumentLink('data:image/png;base64,AAAA')).toBe(false);
    expect(isAcceptableDocumentLink('/relative')).toBe(false);
  });
});

describe('isLinkExpired', () => {
  const now = Date.parse('2026-12-04T10:00:00Z');
  it('treats missing, invalid and nearly expired times as expired', () => {
    expect(isLinkExpired(null, now)).toBe(true);
    expect(isLinkExpired('nonsense', now)).toBe(true);
    expect(isLinkExpired('2026-12-04T10:00:03Z', now)).toBe(true);
    expect(isLinkExpired('2026-12-04T10:04:00Z', now)).toBe(false);
  });
});
