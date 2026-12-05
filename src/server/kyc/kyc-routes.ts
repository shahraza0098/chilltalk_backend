import { requireClerkSession, requireClerkUserId } from '@/lib/auth';
import { prismaAdminAuditStore } from '@/server/admin/admin-audit';
import { clerkUserGateway } from '@/server/users/clerk-gateway';
import { prismaUserStore } from '@/server/users/user-store';
import { scannerFromEnv } from '@/server/security/malware-scanner';
import { MAX_KYC_DOCUMENT_BYTES } from './kyc-documents';
import { createAdminKycHandlers, createHostKycHandlers, type KycHandlerDeps } from './kyc-handlers';
import { createScanSweepHandlers } from './kyc-scan-handlers';
import { supabaseKycStorage } from './kyc-storage';
import { prismaKycStore } from './kyc-store';

/** Production wiring shared by the `/api/hosts/kyc/*`, `/api/admin/kyc/*` and `/api/internal/kyc/*` route files. */
const deps: KycHandlerDeps = {
  store: prismaUserStore,
  clerk: clerkUserGateway,
  kyc: prismaKycStore,
  storage: supabaseKycStorage,
  // Fails closed: with no CLAMD_SOCKET / CLAMD_HOST configured, every scan fails and nothing is CLEAN.
  scanner: scannerFromEnv(process.env, MAX_KYC_DOCUMENT_BYTES),
  requireClerkUserId,
  requireSession: requireClerkSession,
  audit: prismaAdminAuditStore,
};

export const hostKycHandlers = createHostKycHandlers(deps);
export const adminKycHandlers = createAdminKycHandlers(deps);
export const scanSweepHandlers = createScanSweepHandlers({ ...deps, sweepSecret: () => process.env.KYC_SCAN_SWEEP_SECRET });
