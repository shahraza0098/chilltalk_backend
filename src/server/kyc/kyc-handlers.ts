import { parseInput, readJsonBody } from '@/lib/api/request';
import { jsonData, toErrorResponse } from '@/lib/api/response';
import type { ClerkSession } from '@/lib/auth';
import type { AdminAuditStore } from '@/server/admin/admin-audit';
import { requireAdmin } from '@/server/admin/admin-access';
import {
  approveSchema,
  decideKycApplication,
  getKycApplication,
  listKycApplications,
  listQuerySchema,
  rejectSchema,
  reopenSchema,
  requestResubmissionSchema,
  type KycDecision,
} from './kyc-admin';
import {
  confirmDocument,
  confirmDocumentSchema,
  deleteDocument,
  getMyKyc,
  requestUploadUrl,
  submitKyc,
  uploadUrlRequestSchema,
  type KycDeps,
} from './kyc-host';

export const MAX_KYC_BODY_BYTES = 4 * 1024;

export type KycHandlerDeps = KycDeps & {
  /** Resolves the signed-in caller's Clerk id or throws a 401 `ApiError`. */
  requireClerkUserId: () => Promise<string>;
  /** Resolves the caller's verified Clerk session or throws 401. */
  requireSession: () => Promise<ClerkSession>;
  audit: AdminAuditStore;
};

type Params<K extends string> = { params: Promise<Record<K, string>> };

/**
 * Host KYC handlers (`/api/hosts/kyc/*`). The host is always the Clerk session's user; paths,
 * document ids and application ids from the request are checked against that host.
 */
export function createHostKycHandlers(deps: KycHandlerDeps) {
  return {
    async uploadUrl(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const input = parseInput(uploadUrlRequestSchema, await readJsonBody(request, MAX_KYC_BODY_BYTES));
        return jsonData(await requestUploadUrl(deps, clerkUserId, input), 201);
      } catch (error) {
        return toErrorResponse(error, 'POST /api/hosts/kyc/upload-url');
      }
    },

    async confirm(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const { storagePath } = parseInput(confirmDocumentSchema, await readJsonBody(request, MAX_KYC_BODY_BYTES));
        const { document, created } = await confirmDocument(deps, clerkUserId, storagePath);
        return jsonData(document, created ? 201 : 200);
      } catch (error) {
        return toErrorResponse(error, 'POST /api/hosts/kyc/documents/confirm');
      }
    },

    async deleteDocument(_request: Request, { params }: Params<'documentId'>): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const { documentId } = await params;
        await deleteDocument(deps, clerkUserId, documentId);
        return jsonData({ deleted: true, documentId });
      } catch (error) {
        return toErrorResponse(error, 'DELETE /api/hosts/kyc/documents/[documentId]');
      }
    },

    async submit(): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        return jsonData(await submitKyc(deps, clerkUserId));
      } catch (error) {
        return toErrorResponse(error, 'POST /api/hosts/kyc/submit');
      }
    },

    async getMe(): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        return jsonData(await getMyKyc(deps, clerkUserId));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/hosts/kyc/me');
      }
    },
  };
}

/**
 * Admin KYC review handlers (`/api/admin/kyc/*`). Every handler authorizes the caller with
 * `requireAdmin` before reading any input.
 */
export function createAdminKycHandlers(deps: KycHandlerDeps) {
  function decide(kind: KycDecision['kind'], route: string) {
    return async (request: Request, { params }: Params<'applicationId'>): Promise<Response> => {
      try {
        const admin = await requireAdmin(deps);
        const { applicationId } = await params;
        const body = await readJsonBody(request, MAX_KYC_BODY_BYTES);
        const decision: KycDecision =
          kind === 'approve'
            ? { kind, input: parseInput(approveSchema, body) }
            : kind === 'reject'
              ? { kind, input: parseInput(rejectSchema, body) }
              : kind === 'reopen'
                ? { kind, input: parseInput(reopenSchema, body) }
                : { kind, input: parseInput(requestResubmissionSchema, body) };
        return jsonData(await decideKycApplication(deps, admin, applicationId, decision));
      } catch (error) {
        return toErrorResponse(error, route);
      }
    };
  }

  return {
    async list(request: Request): Promise<Response> {
      try {
        const admin = await requireAdmin(deps);
        const query = parseInput(listQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
        return jsonData(await listKycApplications(deps, admin, query));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/admin/kyc');
      }
    },

    async getOne(_request: Request, { params }: Params<'applicationId'>): Promise<Response> {
      try {
        const admin = await requireAdmin(deps);
        const { applicationId } = await params;
        return jsonData(await getKycApplication(deps, admin, applicationId));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/admin/kyc/[applicationId]');
      }
    },

    approve: decide('approve', 'POST /api/admin/kyc/[applicationId]/approve'),
    reject: decide('reject', 'POST /api/admin/kyc/[applicationId]/reject'),
    requestResubmission: decide('request-resubmission', 'POST /api/admin/kyc/[applicationId]/request-resubmission'),
    reopen: decide('reopen', 'POST /api/admin/kyc/[applicationId]/reopen'),
  };
}
