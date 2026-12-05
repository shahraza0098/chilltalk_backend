/** Minimal but structurally valid JPEG and PNG files for tests, with optional metadata. */

const enc = new TextEncoder();

function bytes(...parts: Array<number[] | Uint8Array | string>): Uint8Array {
  const arrays = parts.map((p) => (typeof p === 'string' ? enc.encode(p) : p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.byteLength, 0));
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.byteLength;
  }
  return out;
}

function segment(marker: number, payload: Uint8Array | string): Uint8Array {
  const data = typeof payload === 'string' ? enc.encode(payload) : payload;
  const length = data.byteLength + 2;
  return bytes([0xff, marker, length >> 8, length & 0xff], data);
}

export type JpegOptions = { width?: number; height?: number; exif?: string; comment?: string; scanBytes?: number };

/** A baseline JPEG: SOI, APP0 (JFIF), optional APP1 (EXIF) and COM, APP2 (ICC), DQT, SOF0, DHT, SOS, data, EOI. */
export function jpeg({ width = 400, height = 300, exif, comment, scanBytes = 4000 }: JpegOptions = {}): Uint8Array {
  const parts: Uint8Array[] = [Uint8Array.from([0xff, 0xd8]), segment(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0')];
  if (exif !== undefined) parts.push(segment(0xe1, `Exif\0\0${exif}`));
  if (comment !== undefined) parts.push(segment(0xfe, comment));
  parts.push(segment(0xe2, 'ICC_PROFILE\0\x01\x01colour-data'));
  parts.push(segment(0xdb, new Uint8Array(65)));
  parts.push(segment(0xc0, Uint8Array.from([8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0])));
  parts.push(segment(0xc4, new Uint8Array(20)));
  parts.push(segment(0xda, Uint8Array.from([1, 1, 0, 0, 0x3f, 0])));
  parts.push(new Uint8Array(scanBytes).fill(0x55));
  parts.push(Uint8Array.from([0xff, 0xd9]));
  return bytes(...parts);
}

function chunk(type: string, data: Uint8Array | string): Uint8Array {
  const payload = typeof data === 'string' ? enc.encode(data) : data;
  const length = payload.byteLength;
  return bytes([length >>> 24, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff], type, payload, [0, 0, 0, 0]);
}

export type PngOptions = { width?: number; height?: number; text?: string; exif?: string; dataBytes?: number };

/** A PNG: signature, IHDR, optional tEXt / eXIf / tIME, IDAT, IEND. */
export function png({ width = 400, height = 300, text, exif, dataBytes = 4000 }: PngOptions = {}): Uint8Array {
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, width);
  new DataView(ihdr.buffer).setUint32(4, height);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (text !== undefined) parts.push(chunk('tEXt', `Comment\0${text}`), chunk('tIME', new Uint8Array(7)));
  if (exif !== undefined) parts.push(chunk('eXIf', exif));
  parts.push(chunk('IDAT', new Uint8Array(dataBytes).fill(0x78)), chunk('IEND', new Uint8Array(0)));
  return bytes(...parts);
}

export function contains(haystack: Uint8Array, needle: string): boolean {
  return Buffer.from(haystack).includes(Buffer.from(needle, 'latin1'));
}
