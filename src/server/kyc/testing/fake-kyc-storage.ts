import { KycObjectTooLargeError, KycStorageUnavailableError, type KycStorage } from '../kyc-storage';

type Operation = keyof KycStorage;

/**
 * In-memory stand-in for the private bucket. `put` plays the client's upload to a signed URL;
 * `failNext` / `unavailable` simulate Storage outages.
 */
export class FakeKycStorage implements KycStorage {
  readonly objects = new Map<string, Uint8Array>();
  readonly issuedUploads: string[] = [];
  readonly removed: string[] = [];
  readonly downloadUrlsIssued: string[] = [];
  /** Every operation fails while set. */
  unavailable = false;
  private failures = new Set<Operation>();

  failNext(operation: Operation): void {
    this.failures.add(operation);
  }

  put(path: string, bytes: Uint8Array): void {
    this.objects.set(path, bytes);
  }

  private guard(operation: Operation): void {
    if (this.unavailable || this.failures.delete(operation)) throw new KycStorageUnavailableError(operation);
  }

  async createUploadUrl(path: string) {
    this.guard('createUploadUrl');
    this.issuedUploads.push(path);
    return { uploadUrl: `https://storage.test/object/upload/sign/host-kyc-documents/${path}?token=upload-token`, token: 'upload-token' };
  }

  /** Content type of each object written server-side with `upload`. */
  readonly contentTypes = new Map<string, string>();

  async upload(path: string, bytes: Uint8Array, contentType: string) {
    this.guard('upload');
    if (this.objects.has(path)) throw new Error(`object already exists: ${path}`);
    this.objects.set(path, bytes);
    this.contentTypes.set(path, contentType);
  }

  async stat(path: string) {
    this.guard('stat');
    const bytes = this.objects.get(path);
    return bytes ? { size: bytes.byteLength } : null;
  }

  async read(path: string, maxBytes: number) {
    this.guard('read');
    const bytes = this.objects.get(path);
    if (!bytes) return null;
    if (bytes.byteLength > maxBytes) throw new KycObjectTooLargeError();
    return bytes;
  }

  async createDownloadUrl(path: string, expiresInSeconds: number) {
    this.guard('createDownloadUrl');
    this.downloadUrlsIssued.push(path);
    return `https://storage.test/object/sign/host-kyc-documents/${path}?token=download-token&expires=${expiresInSeconds}`;
  }

  async createDownloadUrls(paths: string[], expiresInSeconds: number) {
    this.guard('createDownloadUrls');
    const urls = new Map<string, string | null>();
    for (const path of paths) {
      this.downloadUrlsIssued.push(path);
      urls.set(path, `https://storage.test/object/sign/bucket/${path}?token=download-token&expires=${expiresInSeconds}`);
    }
    return urls;
  }

  async remove(paths: string[]) {
    this.guard('remove');
    for (const path of paths) {
      this.objects.delete(path);
      this.removed.push(path);
    }
  }
}

/** Minimal valid files of each accepted format, padded to `size` bytes. */
export const files = {
  pdf(size = 4096, body = ''): Uint8Array {
    const head = `%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n${body}\n`;
    const tail = '\ntrailer << /Root 1 0 R >>\n%%EOF\n';
    return new TextEncoder().encode(head + ' '.repeat(Math.max(0, size - head.length - tail.length)) + tail);
  },
  /**
   * A well-formed PDF whose single content stream is `content` (FlateDecode-compressed when
   * `deflate` is given). ClamAV scans extracted PDF streams as files, so a stream holding the EICAR
   * string is detected even though the PDF passes our file-signature checks.
   */
  pdfWithStream(content: Uint8Array, deflate?: (bytes: Uint8Array) => Uint8Array): Uint8Array {
    const body = deflate ? deflate(content) : content;
    const encoder = new TextEncoder();
    const head = encoder.encode(
      `%PDF-1.7
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj
3 0 obj << /Length ${body.byteLength}${deflate ? ' /Filter /FlateDecode' : ''} >>
stream
`,
    );
    const tail = encoder.encode(`
endstream
endobj
${' '.repeat(2048)}
trailer << /Root 1 0 R >>
%%EOF
`);
    const out = new Uint8Array(head.byteLength + body.byteLength + tail.byteLength);
    out.set(head);
    out.set(body, head.byteLength);
    out.set(tail, head.byteLength + body.byteLength);
    return out;
  },
  jpeg(size = 4096): Uint8Array {
    const bytes = new Uint8Array(size);
    bytes.set([0xff, 0xd8, 0xff, 0xe0]);
    bytes.set([0xff, 0xd9], size - 2);
    return bytes;
  },
  png(size = 4096): Uint8Array {
    const bytes = new Uint8Array(size);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
    return bytes;
  },
  executable(size = 4096): Uint8Array {
    const bytes = new Uint8Array(size);
    bytes.set([0x4d, 0x5a, 0x90, 0x00]); // "MZ" Windows executable
    return bytes;
  },
};
