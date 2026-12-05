import { createHash, randomUUID } from 'node:crypto';

/**
 * KYC document rules: which documents exist, which file types each accepts, how storage paths
 * are built and parsed, and how uploaded bytes are checked. Nothing here trusts the client's
 * MIME type, file name or extension; the stored bytes decide.
 */

export const KYC_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export type KycMimeType = (typeof KYC_MIME_TYPES)[number];

const ANY_FORMAT: readonly KycMimeType[] = KYC_MIME_TYPES;
const IMAGE_ONLY: readonly KycMimeType[] = ['image/jpeg', 'image/png'];

export const KYC_DOCUMENT_TYPES = {
  IDENTITY_DOCUMENT_FRONT: { required: true, mimeTypes: ANY_FORMAT },
  IDENTITY_DOCUMENT_BACK: { required: false, mimeTypes: ANY_FORMAT },
  SELFIE_WITH_DOCUMENT: { required: true, mimeTypes: IMAGE_ONLY },
  ADDRESS_PROOF: { required: false, mimeTypes: ANY_FORMAT },
} as const satisfies Record<string, { required: boolean; mimeTypes: readonly KycMimeType[] }>;

export type KycDocumentType = keyof typeof KYC_DOCUMENT_TYPES;
export const KYC_DOCUMENT_TYPE_NAMES = Object.keys(KYC_DOCUMENT_TYPES) as [KycDocumentType, ...KycDocumentType[]];
export const REQUIRED_KYC_DOCUMENT_TYPES = KYC_DOCUMENT_TYPE_NAMES.filter((type) => KYC_DOCUMENT_TYPES[type].required);

export const MAX_KYC_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const MIN_KYC_DOCUMENT_BYTES = 1024;

const EXTENSION_BY_MIME: Record<KycMimeType, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};
const MIME_BY_EXTENSION = Object.fromEntries(Object.entries(EXTENSION_BY_MIME).map(([mime, ext]) => [ext, mime])) as Record<
  string,
  KycMimeType
>;

export function isKycDocumentType(value: string): value is KycDocumentType {
  return Object.hasOwn(KYC_DOCUMENT_TYPES, value);
}

export function acceptsMimeType(documentType: KycDocumentType, mimeType: string): mimeType is KycMimeType {
  return (KYC_DOCUMENT_TYPES[documentType].mimeTypes as readonly string[]).includes(mimeType);
}

// ---------------------------------------------------------------------------
// Storage paths: `<hostProfileId>/<DOCUMENT_TYPE>/<uuid v4>.<ext>`
// ---------------------------------------------------------------------------

/** A fresh, unguessable object path inside the host's own prefix. */
export function buildKycStoragePath(hostId: string, documentType: KycDocumentType, mimeType: KycMimeType): string {
  if (!/^[a-z0-9]{1,64}$/.test(hostId)) throw new Error('Unexpected host id format');
  return `${hostId}/${documentType}/${randomUUID()}.${EXTENSION_BY_MIME[mimeType]}`;
}

const STORAGE_PATH = new RegExp(
  `^([a-z0-9]{1,64})/(${KYC_DOCUMENT_TYPE_NAMES.join('|')})/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\\.(pdf|jpg|png)$`,
);

export type ParsedKycStoragePath = { hostId: string; documentType: KycDocumentType; mimeType: KycMimeType };

/**
 * Parses a path this service issued. Anything else (other shapes, `..`, slashes, encoded
 * characters, unknown types) returns null, so a client-supplied path cannot escape its prefix.
 */
export function parseKycStoragePath(path: string): ParsedKycStoragePath | null {
  const match = STORAGE_PATH.exec(path);
  if (!match) return null;
  const [, hostId, documentType, , extension] = match;
  const mimeType = MIME_BY_EXTENSION[extension!];
  if (!hostId || !documentType || !mimeType || !isKycDocumentType(documentType)) return null;
  if (!acceptsMimeType(documentType, mimeType)) return null;
  return { hostId, documentType, mimeType };
}

// ---------------------------------------------------------------------------
// Content checks
// ---------------------------------------------------------------------------

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
  return signature.every((byte, index) => bytes[index] === byte);
}

/** The file type its leading bytes identify, or null when it is not an accepted format. */
export function detectKycMimeType(bytes: Uint8Array): KycMimeType | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'; // %PDF-
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  // PNG signature followed by the mandatory IHDR chunk.
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])) {
    return 'image/png';
  }
  return null;
}

/** True when the two-byte marker occurs within the last 1 KiB (trailing padding is common). */
function hasMarkerNearEnd(bytes: Uint8Array, first: number, second: number): boolean {
  for (let i = bytes.byteLength - 2; i >= Math.max(0, bytes.byteLength - 1024); i--) {
    if (bytes[i] === first && bytes[i + 1] === second) return true;
  }
  return false;
}

/**
 * PDF features a reviewer's viewer could act on, or that hide the content from review. A plain
 * scan of the raw bytes; content inside compressed object streams is not inspected, which is
 * why malware scanning remains a separate production requirement.
 */
const PDF_DISALLOWED = /\/(JavaScript|JS|Launch|EmbeddedFile|RichMedia|XFA|Encrypt)\b/;

export type KycContentCheck =
  | { ok: true; mimeType: KycMimeType; sizeBytes: number; sha256: string }
  | { ok: false; reason: 'TOO_SMALL' | 'TOO_LARGE' | 'UNSUPPORTED_FORMAT' | 'FORMAT_MISMATCH' | 'MALFORMED' | 'ACTIVE_CONTENT' };

/** Checks stored bytes against the type the upload was issued for. */
export function inspectKycDocument(bytes: Uint8Array, expected: KycMimeType): KycContentCheck {
  if (bytes.byteLength < MIN_KYC_DOCUMENT_BYTES) return { ok: false, reason: 'TOO_SMALL' };
  if (bytes.byteLength > MAX_KYC_DOCUMENT_BYTES) return { ok: false, reason: 'TOO_LARGE' };
  const detected = detectKycMimeType(bytes);
  if (detected === null) return { ok: false, reason: 'UNSUPPORTED_FORMAT' };
  if (detected !== expected) return { ok: false, reason: 'FORMAT_MISMATCH' };

  if (detected === 'application/pdf') {
    const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
    if (!text.slice(-2048).includes('%%EOF')) return { ok: false, reason: 'MALFORMED' };
    if (PDF_DISALLOWED.test(text)) return { ok: false, reason: 'ACTIVE_CONTENT' };
  }
  if (detected === 'image/jpeg' && !hasMarkerNearEnd(bytes, 0xff, 0xd9)) return { ok: false, reason: 'MALFORMED' }; // EOI

  return { ok: true, mimeType: detected, sizeBytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') };
}
