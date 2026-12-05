/**
 * Operator entry point for KYC malware scanning, the same work as POST /api/internal/kyc/scan-sweep.
 *
 *   pnpm kyc:scan-sweep            scan every due document (pending, stuck, retryable failures)
 *   pnpm kyc:scan-sweep --report   scanner health and stuck / failed counts only; changes nothing
 *
 * Exits 1 when the scanner is unhealthy or documents are stuck or permanently failed, so it can
 * back a cron job's alerting.
 */
import { db } from '@/prisma/db';
import { MAX_KYC_DOCUMENT_BYTES } from '@/server/kyc/kyc-documents';
import { runScanSweep, scanReport } from '@/server/kyc/kyc-scan';
import { supabaseKycStorage } from '@/server/kyc/kyc-storage';
import { prismaKycStore } from '@/server/kyc/kyc-store';
import { MalwareScanError, scannerFromEnv } from '@/server/security/malware-scanner';

async function main(): Promise<number> {
  const deps = { kyc: prismaKycStore, storage: supabaseKycStorage, scanner: scannerFromEnv(process.env, MAX_KYC_DOCUMENT_BYTES) };
  let scanner: { healthy: boolean; engine?: string; error?: string };
  try {
    scanner = { healthy: true, engine: (await deps.scanner.health()).engine };
  } catch (error) {
    scanner = { healthy: false, error: error instanceof MalwareScanError ? error.code : 'UNKNOWN' };
  }
  const result = process.argv.includes('--report') ? { report: await scanReport(deps) } : await runScanSweep(deps);
  console.log(JSON.stringify({ scanner, ...result }, null, 2));
  const { report } = result;
  return scanner.healthy && report.stuck === 0 && report.permanentlyFailed === 0 ? 0 : 1;
}

main()
  .then((code) => (process.exitCode = code))
  .catch((error) => {
    console.error(JSON.stringify({ level: 'error', message: 'KYC scan sweep failed', errorName: (error as Error).name }));
    process.exitCode = 1;
  })
  .finally(() => db.close());
