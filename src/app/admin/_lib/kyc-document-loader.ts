/**
 * Loads one KYC document for viewing in the console, from the short-lived signed link the KYC detail
 * endpoint issued (after `requireAdmin`, and recorded in the KYC audit trail).
 *
 * The browser fetches the file straight from private storage. It is never proxied through our
 * server, never written to the HTTP cache (`cache: 'no-store'`), and sends no cookies and no
 * referrer. The bytes are shown from memory (an object URL the viewer revokes when it closes), and
 * the console offers no download. Nothing about the document is logged.
 */

/** Matches `MAX_KYC_DOCUMENT_BYTES` (`src/server/kyc/kyc-documents.ts`, checked by a test); larger responses are refused. */
export const MAX_VIEWABLE_DOCUMENT_BYTES = 10 * 1024 * 1024;

export const VIEWABLE_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;

export type DocumentLoadFailure = 'EXPIRED' | 'UNAVAILABLE' | 'UNEXPECTED_TYPE' | 'TOO_LARGE' | 'INVALID_LINK';
export type DocumentLoadResult = { ok: true; blob: Blob } | { ok: false; reason: DocumentLoadFailure };

export const DOCUMENT_LOAD_MESSAGES: Record<DocumentLoadFailure, string> = {
  EXPIRED: 'The viewing link has expired. Reload the page to get new links.',
  UNAVAILABLE: 'The document could not be loaded from storage. Try again, or reload the page.',
  UNEXPECTED_TYPE: 'Storage returned a different file type than was recorded. The document was not displayed.',
  TOO_LARGE: 'The file is larger than any accepted KYC document. It was not displayed.',
  INVALID_LINK: 'The viewing link is not valid. Reload the page to get new links.',
};

export function isViewableMimeType(mimeType: string | null | undefined): mimeType is (typeof VIEWABLE_MIME_TYPES)[number] {
  return typeof mimeType === 'string' && (VIEWABLE_MIME_TYPES as readonly string[]).includes(mimeType);
}

/** True when the link's expiry time has passed (with a few seconds' margin for the request itself). */
export function isLinkExpired(expiresAt: string | null | undefined, now: number = Date.now()): boolean {
  if (!expiresAt) return true;
  const at = Date.parse(expiresAt);
  return Number.isNaN(at) || at - 5_000 <= now;
}

/** Only HTTPS links, except plain HTTP to a local storage emulator. */
export function isAcceptableDocumentLink(link: string): boolean {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
}

export async function loadKycDocument(
  link: string,
  expectedMimeType: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DocumentLoadResult> {
  if (!isAcceptableDocumentLink(link)) return { ok: false, reason: 'INVALID_LINK' };
  if (!isViewableMimeType(expectedMimeType)) return { ok: false, reason: 'UNEXPECTED_TYPE' };

  let response: Response;
  try {
    response = await fetchImpl(link, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      mode: 'cors',
      redirect: 'error',
    });
  } catch {
    return { ok: false, reason: 'UNAVAILABLE' };
  }

  // Storage answers an expired or tampered signature with 400/401/403.
  if (response.status === 400 || response.status === 401 || response.status === 403) return { ok: false, reason: 'EXPIRED' };
  if (!response.ok) return { ok: false, reason: 'UNAVAILABLE' };

  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_VIEWABLE_DOCUMENT_BYTES) return { ok: false, reason: 'TOO_LARGE' };

  const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (contentType !== expectedMimeType) return { ok: false, reason: 'UNEXPECTED_TYPE' };

  let bytes: ArrayBuffer;
  try {
    bytes = await response.arrayBuffer();
  } catch {
    return { ok: false, reason: 'UNAVAILABLE' };
  }
  if (bytes.byteLength > MAX_VIEWABLE_DOCUMENT_BYTES) return { ok: false, reason: 'TOO_LARGE' };
  // The blob's type is the recorded one, never anything else the response claimed.
  return { ok: true, blob: new Blob([bytes], { type: expectedMimeType }) };
}
