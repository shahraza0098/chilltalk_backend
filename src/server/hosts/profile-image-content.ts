import { createHash } from 'node:crypto';

/**
 * Checks and cleans an uploaded profile photo from its actual bytes. Nothing from the client
 * (MIME type, file name) is trusted. Metadata that can identify or locate a host (EXIF incl. GPS,
 * XMP, Photoshop data, comments, PNG text and time chunks) is removed; segments that affect how the
 * image renders (JPEG APP0/JFIF, APP2/ICC profile, APP14/Adobe; PNG colour chunks) are kept.
 */

export const PROFILE_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png'] as const;
export type ProfileImageMimeType = (typeof PROFILE_IMAGE_MIME_TYPES)[number];

export const MAX_PROFILE_IMAGE_BYTES = 5 * 1024 * 1024;
export const MIN_PROFILE_IMAGE_BYTES = 1024;
export const MIN_PROFILE_IMAGE_SIDE = 100;
export const MAX_PROFILE_IMAGE_SIDE = 6000;

export type ProfileImageCheck =
  | { ok: true; mimeType: ProfileImageMimeType; bytes: Uint8Array; width: number; height: number; sha256: string }
  | { ok: false; reason: 'TOO_SMALL' | 'TOO_LARGE' | 'UNSUPPORTED_FORMAT' | 'FORMAT_MISMATCH' | 'MALFORMED' | 'BAD_DIMENSIONS' };

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function detectProfileImageType(bytes: Uint8Array): ProfileImageMimeType | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return 'image/png';
  return null;
}

/** JPEG markers dropped: APP1 (EXIF/XMP), APP3-APP13 (incl. Photoshop IRB), APP15, COM. */
function isJpegMetadata(marker: number): boolean {
  return marker === 0xe1 || (marker >= 0xe3 && marker <= 0xed) || marker === 0xef || marker === 0xfe;
}

/** Start-of-frame markers carrying the image dimensions. */
function isJpegFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function stripJpeg(bytes: Uint8Array): { bytes: Uint8Array; width: number; height: number } | null {
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let width = 0;
  let height = 0;
  let i = 2;
  while (i + 1 < bytes.byteLength) {
    if (bytes[i] !== 0xff) return null;
    let marker = bytes[i + 1]!;
    while (marker === 0xff && i + 2 < bytes.byteLength) marker = bytes[++i + 1]!; // fill bytes
    if (marker === 0xda) {
      // Start of scan: the entropy-coded data (and any later segments) is copied unchanged.
      if (width === 0 || height === 0) return null;
      parts.push(bytes.subarray(i));
      const tail = bytes.subarray(Math.max(0, bytes.byteLength - 1024));
      const hasEnd = tail.some((b, k) => b === 0xff && tail[k + 1] === 0xd9);
      return hasEnd ? { bytes: concat(parts), width, height } : null;
    }
    if (marker === 0xd8 || marker === 0xd9) return null; // nested SOI or EOI before any scan
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      parts.push(bytes.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (i + 3 >= bytes.byteLength) return null;
    const length = (bytes[i + 2]! << 8) | bytes[i + 3]!;
    const end = i + 2 + length;
    if (length < 2 || end > bytes.byteLength) return null;
    if (isJpegFrame(marker)) {
      if (length < 7) return null;
      height = (bytes[i + 5]! << 8) | bytes[i + 6]!;
      width = (bytes[i + 7]! << 8) | bytes[i + 8]!;
    }
    if (!isJpegMetadata(marker)) parts.push(bytes.subarray(i, end));
    i = end;
  }
  return null;
}

/** PNG chunks dropped: EXIF, all text chunks, modification time. */
const PNG_METADATA = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

function stripPng(bytes: Uint8Array): { bytes: Uint8Array; width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let width = 0;
  let height = 0;
  let i = 8;
  let first = true;
  while (i + 12 <= bytes.byteLength) {
    const length = view.getUint32(i);
    const type = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
    const end = i + 12 + length;
    if (end > bytes.byteLength || !/^[A-Za-z]{4}$/.test(type)) return null;
    if (first) {
      if (type !== 'IHDR' || length !== 13) return null;
      width = view.getUint32(i + 8);
      height = view.getUint32(i + 12);
      first = false;
    }
    if (!PNG_METADATA.has(type)) parts.push(bytes.subarray(i, end));
    if (type === 'IEND') return { bytes: concat(parts), width, height };
    i = end;
  }
  return null;
}

/** Validates the bytes as the expected image type and returns a metadata-free copy. */
export function cleanProfileImage(bytes: Uint8Array, expected: ProfileImageMimeType): ProfileImageCheck {
  if (bytes.byteLength < MIN_PROFILE_IMAGE_BYTES) return { ok: false, reason: 'TOO_SMALL' };
  if (bytes.byteLength > MAX_PROFILE_IMAGE_BYTES) return { ok: false, reason: 'TOO_LARGE' };
  const detected = detectProfileImageType(bytes);
  if (detected === null) return { ok: false, reason: 'UNSUPPORTED_FORMAT' };
  if (detected !== expected) return { ok: false, reason: 'FORMAT_MISMATCH' };
  const cleaned = detected === 'image/jpeg' ? stripJpeg(bytes) : stripPng(bytes);
  if (cleaned === null) return { ok: false, reason: 'MALFORMED' };
  const { width, height } = cleaned;
  if ([width, height].some((side) => side < MIN_PROFILE_IMAGE_SIDE || side > MAX_PROFILE_IMAGE_SIDE)) {
    return { ok: false, reason: 'BAD_DIMENSIONS' };
  }
  return {
    ok: true,
    mimeType: detected,
    bytes: cleaned.bytes,
    width,
    height,
    sha256: createHash('sha256').update(cleaned.bytes).digest('hex'),
  };
}
