import { describe, expect, it } from 'vitest';
import { cleanProfileImage, MAX_PROFILE_IMAGE_BYTES } from './profile-image-content';
import { contains, jpeg, png } from './testing/image-fixtures';

const GPS = 'GPSLatitude=25.5941N GPSLongitude=85.1376E';

describe('cleanProfileImage', () => {
  it('strips EXIF (incl. GPS) and comments from a JPEG, keeping what affects rendering', () => {
    const original = jpeg({ exif: GPS, comment: 'shot at home' });
    const result = cleanProfileImage(original, 'image/jpeg');
    expect(result).toMatchObject({ ok: true, mimeType: 'image/jpeg', width: 400, height: 300 });
    if (!result.ok) return;
    expect(contains(original, 'GPSLatitude')).toBe(true);
    expect(contains(result.bytes, 'GPSLatitude')).toBe(false);
    expect(contains(result.bytes, 'Exif')).toBe(false);
    expect(contains(result.bytes, 'shot at home')).toBe(false);
    expect(contains(result.bytes, 'JFIF')).toBe(true);
    expect(contains(result.bytes, 'ICC_PROFILE')).toBe(true);
    expect([...result.bytes.subarray(0, 2)]).toEqual([0xff, 0xd8]);
    expect([...result.bytes.subarray(-2)]).toEqual([0xff, 0xd9]);
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('strips text, time and EXIF chunks from a PNG', () => {
    const original = png({ text: 'owner phone 98765', exif: GPS });
    const result = cleanProfileImage(original, 'image/png');
    expect(result).toMatchObject({ ok: true, mimeType: 'image/png', width: 400, height: 300 });
    if (!result.ok) return;
    for (const leaked of ['owner phone', 'GPSLatitude', 'tEXt', 'tIME', 'eXIf']) expect(contains(result.bytes, leaked)).toBe(false);
    for (const kept of ['IHDR', 'IDAT', 'IEND']) expect(contains(result.bytes, kept)).toBe(true);
  });

  it('leaves an image without metadata byte-for-byte equal', () => {
    const original = jpeg();
    const result = cleanProfileImage(original, 'image/jpeg');
    expect(result.ok && Buffer.compare(Buffer.from(result.bytes), Buffer.from(original))).toBe(0);
  });

  it.each([
    ['a tiny file', jpeg().slice(0, 500), 'image/jpeg', 'TOO_SMALL'],
    ['an oversized file', jpeg({ scanBytes: MAX_PROFILE_IMAGE_BYTES }), 'image/jpeg', 'TOO_LARGE'],
    ['a PDF', new TextEncoder().encode('%PDF-1.7' + ' '.repeat(4000)), 'image/jpeg', 'UNSUPPORTED_FORMAT'],
    ['a PNG declared as JPEG', png(), 'image/jpeg', 'FORMAT_MISMATCH'],
    ['a JPEG cut before the image data', jpeg().slice(0, 1100), 'image/jpeg', 'MALFORMED'],
    ['a JPEG without an end marker', jpeg().slice(0, -2), 'image/jpeg', 'MALFORMED'],
    ['a PNG without IEND', png().slice(0, -12), 'image/png', 'MALFORMED'],
    ['a tiny picture', jpeg({ width: 50, height: 50 }), 'image/jpeg', 'BAD_DIMENSIONS'],
    ['a huge picture', png({ width: 9000, height: 9000 }), 'image/png', 'BAD_DIMENSIONS'],
  ] as const)('rejects %s', (_label, input, declared, reason) => {
    expect(cleanProfileImage(input, declared)).toEqual({ ok: false, reason });
  });
});
