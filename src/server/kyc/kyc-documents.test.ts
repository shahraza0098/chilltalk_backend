import { describe, expect, it } from 'vitest';
import {
  buildKycStoragePath,
  detectKycMimeType,
  inspectKycDocument,
  MAX_KYC_DOCUMENT_BYTES,
  parseKycStoragePath,
} from './kyc-documents';
import { files } from './testing/fake-kyc-storage';

describe('KYC storage paths', () => {
  it('builds unique paths that parse back to the same host and type', () => {
    const a = buildKycStoragePath('host123', 'IDENTITY_DOCUMENT_FRONT', 'application/pdf');
    const b = buildKycStoragePath('host123', 'IDENTITY_DOCUMENT_FRONT', 'application/pdf');
    expect(a).not.toBe(b);
    expect(parseKycStoragePath(a)).toEqual({ hostId: 'host123', documentType: 'IDENTITY_DOCUMENT_FRONT', mimeType: 'application/pdf' });
    expect(parseKycStoragePath(buildKycStoragePath('host123', 'SELFIE_WITH_DOCUMENT', 'image/png'))?.mimeType).toBe('image/png');
  });

  it('refuses to build a path for an unexpected host id', () => {
    expect(() => buildKycStoragePath('../other', 'ADDRESS_PROOF', 'image/png')).toThrow();
  });

  it.each([
    'host123/IDENTITY_DOCUMENT_FRONT/../x.pdf',
    '../host123/IDENTITY_DOCUMENT_FRONT/3f2a5c1e-7b8d-4e9f-a0b1-c2d3e4f5a6b7.pdf',
    '/host123/IDENTITY_DOCUMENT_FRONT/3f2a5c1e-7b8d-4e9f-a0b1-c2d3e4f5a6b7.pdf',
    'host123/IDENTITY_DOCUMENT_FRONT/3f2a5c1e-7b8d-4e9f-a0b1-c2d3e4f5a6b7.pdf/extra',
    'host123/IDENTITY_DOCUMENT_FRONT/3F2A5C1E-7B8D-4E9F-A0B1-C2D3E4F5A6B7.pdf',
    'host123/PASSPORT/3f2a5c1e-7b8d-4e9f-a0b1-c2d3e4f5a6b7.pdf',
    'host123/SELFIE_WITH_DOCUMENT/3f2a5c1e-7b8d-4e9f-a0b1-c2d3e4f5a6b7.pdf',
    'host123/IDENTITY_DOCUMENT_FRONT/3f2a5c1e-7b8d-4e9f-a0b1-c2d3e4f5a6b7.exe',
    'host123%2FIDENTITY_DOCUMENT_FRONT%2F3f2a5c1e-7b8d-4e9f-a0b1-c2d3e4f5a6b7.pdf',
    'HOST123/IDENTITY_DOCUMENT_FRONT/3f2a5c1e-7b8d-4e9f-a0b1-c2d3e4f5a6b7.pdf',
  ])('rejects %s', (path) => {
    expect(parseKycStoragePath(path)).toBeNull();
  });
});

describe('KYC content checks', () => {
  it('identifies formats by signature, not by name', () => {
    expect(detectKycMimeType(files.pdf())).toBe('application/pdf');
    expect(detectKycMimeType(files.jpeg())).toBe('image/jpeg');
    expect(detectKycMimeType(files.png())).toBe('image/png');
    expect(detectKycMimeType(files.executable())).toBeNull();
    expect(detectKycMimeType(new TextEncoder().encode('<html><script>alert(1)</script>'))).toBeNull();
  });

  it('accepts valid documents and hashes them', () => {
    const result = inspectKycDocument(files.pdf(), 'application/pdf');
    expect(result).toMatchObject({ ok: true, mimeType: 'application/pdf', sizeBytes: 4096, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(inspectKycDocument(files.jpeg(), 'image/jpeg').ok).toBe(true);
    expect(inspectKycDocument(files.png(), 'image/png').ok).toBe(true);
  });

  it.each([
    ['/JavaScript', '/S /JavaScript'],
    ['/JS', '/JS (x)'],
    ['/Launch', '/S /Launch /F (cmd.exe)'],
    ['/EmbeddedFile', '/Type /EmbeddedFile'],
    ['/Encrypt', '/Encrypt 4 0 R'],
  ])('rejects PDFs containing %s', (_label, body) => {
    expect(inspectKycDocument(files.pdf(4096, body), 'application/pdf')).toEqual({ ok: false, reason: 'ACTIVE_CONTENT' });
  });

  it('does not mistake similar PDF names for active content', () => {
    expect(inspectKycDocument(files.pdf(4096, '/JSONData (x) /Launcher (y)'), 'application/pdf').ok).toBe(true);
  });

  it('rejects truncated JPEGs and oversized files', () => {
    const truncated = files.jpeg(4096);
    truncated.fill(0, 4000);
    expect(inspectKycDocument(truncated, 'image/jpeg')).toEqual({ ok: false, reason: 'MALFORMED' });
    expect(inspectKycDocument(files.pdf(MAX_KYC_DOCUMENT_BYTES + 1), 'application/pdf')).toEqual({ ok: false, reason: 'TOO_LARGE' });
  });
});
