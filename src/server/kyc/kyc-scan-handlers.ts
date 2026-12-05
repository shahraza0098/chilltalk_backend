import { createHash, timingSafeEqual } from 'node:crypto';
import { ApiError, jsonData, toErrorResponse } from '@/lib/api/response';
import { MalwareScanError } from '@/server/security/malware-scanner';
import { runScanSweep, scanReport, type ScanDeps } from './kyc-scan';

export const MIN_SWEEP_SECRET_LENGTH = 32;

export type ScanSweepHandlerDeps = ScanDeps & {
  /** The shared secret a scheduler presents as `Authorization: Bearer <secret>`. */
  sweepSecret: () => string | undefined;
};

/**
 * Operator / scheduler endpoint for KYC malware scanning: `GET` reports scanner health and stuck
 * or failed scans, `POST` runs one sweep. Not for users: it is authorized with a dedicated secret,
 * and is disabled (503) until one of at least 32 characters is configured.
 */
export function createScanSweepHandlers(deps: ScanSweepHandlerDeps) {
  function authorize(request: Request): void {
    const secret = deps.sweepSecret();
    if (!secret || secret.length < MIN_SWEEP_SECRET_LENGTH) {
      throw new ApiError(503, 'SERVICE_MISCONFIGURED', 'The scan sweep is not configured.');
    }
    const header = request.headers.get('authorization') ?? '';
    const presented = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
    // Compare digests so the comparison is constant-time regardless of the presented length.
    const expected = createHash('sha256').update(secret).digest();
    const actual = createHash('sha256').update(presented).digest();
    if (!timingSafeEqual(expected, actual)) throw new ApiError(401, 'UNAUTHENTICATED', 'Invalid credentials.');
  }

  return {
    async GET(request: Request): Promise<Response> {
      try {
        authorize(request);
        let scanner: { healthy: boolean; engine: string | null; error: string | null };
        try {
          scanner = { healthy: true, engine: (await deps.scanner.health()).engine, error: null };
        } catch (error) {
          scanner = { healthy: false, engine: null, error: error instanceof MalwareScanError ? error.code : 'UNKNOWN' };
        }
        const report = await scanReport(deps);
        return jsonData({ scanner, report }, scanner.healthy ? 200 : 503);
      } catch (error) {
        return toErrorResponse(error, 'GET /api/internal/kyc/scan-sweep');
      }
    },

    async POST(request: Request): Promise<Response> {
      try {
        authorize(request);
        const requested = Number(new URL(request.url).searchParams.get('limit') ?? 20);
        const limit = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), 50) : 20;
        return jsonData(await runScanSweep(deps, { limit }));
      } catch (error) {
        return toErrorResponse(error, 'POST /api/internal/kyc/scan-sweep');
      }
    },
  };
}
