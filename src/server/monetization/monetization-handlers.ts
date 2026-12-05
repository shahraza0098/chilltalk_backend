import { parseInput, readJsonBody } from '@/lib/api/request';
import { jsonData, toErrorResponse } from '@/lib/api/response';
import { requireAdmin, type AdminAccessDeps } from '@/server/admin/admin-access';
import {
  activateMonetizationSchema,
  decideMonetization,
  getMonetizationReview,
  getMyQualification,
  listMonetizationReviews,
  monetizationListQuerySchema,
  rejectMonetizationSchema,
  requestMonetizationReview,
  suspendMonetizationSchema,
  type MonetizationAdminDeps,
  type MonetizationDecision,
  type MonetizationDeps,
} from './monetization';

export const MAX_MONETIZATION_BODY_BYTES = 4 * 1024;

/** Host handlers: `GET /api/hosts/qualification/me`, `POST /api/hosts/monetization/request`. */
export function createHostMonetizationHandlers(deps: MonetizationDeps & { requireClerkUserId: () => Promise<string> }) {
  return {
    async qualificationMe(): Promise<Response> {
      try {
        return jsonData(await getMyQualification(deps, await deps.requireClerkUserId()));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/hosts/qualification/me');
      }
    },

    async requestReview(): Promise<Response> {
      try {
        return jsonData(await requestMonetizationReview(deps, await deps.requireClerkUserId()));
      } catch (error) {
        return toErrorResponse(error, 'POST /api/hosts/monetization/request');
      }
    },
  };
}

type Params = { params: Promise<{ hostId: string }> };

/** Admin handlers (`/api/admin/monetization/*`). `requireAdmin` runs before any input is read. */
export function createAdminMonetizationHandlers(deps: AdminAccessDeps & MonetizationAdminDeps) {
  function decide(kind: MonetizationDecision['kind'], route: string) {
    return async (request: Request, { params }: Params): Promise<Response> => {
      try {
        const admin = await requireAdmin(deps);
        const { hostId } = await params;
        const body = await readJsonBody(request, MAX_MONETIZATION_BODY_BYTES);
        const decision: MonetizationDecision =
          kind === 'activate'
            ? { kind, input: parseInput(activateMonetizationSchema, body) }
            : kind === 'reject'
              ? { kind, input: parseInput(rejectMonetizationSchema, body) }
              : { kind, input: parseInput(suspendMonetizationSchema, body) };
        return jsonData(await decideMonetization(deps, admin, hostId, decision));
      } catch (error) {
        return toErrorResponse(error, route);
      }
    };
  }

  return {
    async list(request: Request): Promise<Response> {
      try {
        const admin = await requireAdmin(deps);
        const query = parseInput(monetizationListQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
        return jsonData(await listMonetizationReviews(deps, admin, query));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/admin/monetization');
      }
    },

    async getOne(_request: Request, { params }: Params): Promise<Response> {
      try {
        const admin = await requireAdmin(deps);
        const { hostId } = await params;
        return jsonData(await getMonetizationReview(deps, admin, hostId));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/admin/monetization/[hostId]');
      }
    },

    activate: decide('activate', 'POST /api/admin/monetization/[hostId]/activate'),
    reject: decide('reject', 'POST /api/admin/monetization/[hostId]/reject'),
    suspend: decide('suspend', 'POST /api/admin/monetization/[hostId]/suspend'),
  };
}
