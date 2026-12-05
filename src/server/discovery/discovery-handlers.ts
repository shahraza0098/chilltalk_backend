import { parseInput, readJsonBody } from '@/lib/api/request';
import { jsonData, toErrorResponse } from '@/lib/api/response';
import { requireAdmin, type AdminAccessDeps } from '@/server/admin/admin-access';
import { callEligibilityQuerySchema, getCallEligibility } from '@/server/call-eligibility/call-eligibility';
import {
  discoveryQuerySchema,
  getPublicAvailability,
  getPublicHost,
  hideHostSchema,
  restoreHostSchema,
  searchHosts,
  setHostHidden,
  type DiscoveryAdminDeps,
  type DiscoveryDeps,
} from './discovery';

export const MAX_DISCOVERY_ADMIN_BODY_BYTES = 4 * 1024;

type HostParams = { params: Promise<{ hostId: string }> };

const query = (request: Request) => Object.fromEntries(new URL(request.url).searchParams);

/**
 * Customer discovery handlers (`GET /api/hosts`, `GET /api/hosts/:hostId[/availability|/call-eligibility]`).
 * The customer is always the Clerk session's user; nothing about the caller is read from the request.
 */
export function createDiscoveryHandlers(deps: DiscoveryDeps & { requireClerkUserId: () => Promise<string> }) {
  return {
    async list(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        return jsonData(await searchHosts(deps, clerkUserId, parseInput(discoveryQuerySchema, query(request))));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/hosts');
      }
    },

    async getOne(_request: Request, { params }: HostParams): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const { hostId } = await params;
        return jsonData(await getPublicHost(deps, clerkUserId, hostId));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/hosts/[hostId]');
      }
    },

    async availability(_request: Request, { params }: HostParams): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const { hostId } = await params;
        return jsonData(await getPublicAvailability(deps, clerkUserId, hostId));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/hosts/[hostId]/availability');
      }
    },

    async callEligibility(request: Request, { params }: HostParams): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const { hostId } = await params;
        const { callType } = parseInput(callEligibilityQuerySchema, query(request));
        return jsonData(await getCallEligibility(deps, clerkUserId, hostId, callType));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/hosts/[hostId]/call-eligibility');
      }
    },
  };
}

/** Admin removal from discovery (`/api/admin/hosts/:hostId/discovery/*`). `requireAdmin` runs before any input is read. */
export function createDiscoveryAdminHandlers(deps: AdminAccessDeps & DiscoveryAdminDeps) {
  function set(hidden: boolean, route: string) {
    return async (request: Request, { params }: HostParams): Promise<Response> => {
      try {
        const admin = await requireAdmin(deps);
        const { hostId } = await params;
        const body = await readJsonBody(request, MAX_DISCOVERY_ADMIN_BODY_BYTES);
        const { reason } = parseInput(hidden ? hideHostSchema : restoreHostSchema, body);
        return jsonData(await setHostHidden(deps, admin, hostId, hidden, reason));
      } catch (error) {
        return toErrorResponse(error, route);
      }
    };
  }
  return {
    hide: set(true, 'POST /api/admin/hosts/[hostId]/discovery/hide'),
    restore: set(false, 'POST /api/admin/hosts/[hostId]/discovery/restore'),
  };
}
