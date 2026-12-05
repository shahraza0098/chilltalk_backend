import { parseInput, readJsonBody } from '@/lib/api/request';
import { jsonData, toErrorResponse } from '@/lib/api/response';
import { requireAdmin } from '@/server/admin/admin-access';
import {
  approveHostSchema,
  decideHostApplication,
  getHostApplication,
  hostListQuerySchema,
  listHostApplications,
  rejectHostSchema,
  reopenHostSchema,
  requestHostResubmissionSchema,
  type HostDecision,
  type HostReviewDeps,
} from './host-review';
import {
  approveProfileChangeSchema,
  decideProfileChange,
  getProfileChange,
  listProfileChanges,
  profileChangeListQuerySchema,
  rejectProfileChangeSchema,
  type ProfileChangeDecision,
} from './host-moderation';

export const MAX_HOST_REVIEW_BODY_BYTES = 4 * 1024;

type Params = { params: Promise<{ hostId: string }> };

/**
 * Admin host application review handlers (`/api/admin/hosts/*`). Every handler authorizes the caller
 * with `requireAdmin` before reading the URL, query or body. Reviewer identity always comes from the
 * session, never from the request.
 */
export function createHostReviewHandlers(deps: HostReviewDeps) {
  function decide(kind: HostDecision['kind'], route: string) {
    return async (request: Request, { params }: Params): Promise<Response> => {
      try {
        const admin = await requireAdmin(deps);
        const { hostId } = await params;
        const body = await readJsonBody(request, MAX_HOST_REVIEW_BODY_BYTES);
        const decision: HostDecision =
          kind === 'approve'
            ? { kind, input: parseInput(approveHostSchema, body) }
            : kind === 'reject'
              ? { kind, input: parseInput(rejectHostSchema, body) }
              : kind === 'reopen'
                ? { kind, input: parseInput(reopenHostSchema, body) }
                : { kind, input: parseInput(requestHostResubmissionSchema, body) };
        return jsonData(await decideHostApplication(deps, admin, hostId, decision));
      } catch (error) {
        return toErrorResponse(error, route);
      }
    };
  }

  return {
    async list(request: Request): Promise<Response> {
      try {
        const admin = await requireAdmin(deps);
        const query = parseInput(hostListQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
        return jsonData(await listHostApplications(deps, admin, query));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/admin/hosts');
      }
    },

    async getOne(_request: Request, { params }: Params): Promise<Response> {
      try {
        const admin = await requireAdmin(deps);
        const { hostId } = await params;
        return jsonData(await getHostApplication(deps, admin, hostId));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/admin/hosts/[hostId]');
      }
    },

    approve: decide('approve', 'POST /api/admin/hosts/[hostId]/approve'),
    reject: decide('reject', 'POST /api/admin/hosts/[hostId]/reject'),
    requestResubmission: decide('request-resubmission', 'POST /api/admin/hosts/[hostId]/request-resubmission'),
    reopen: decide('reopen', 'POST /api/admin/hosts/[hostId]/reopen'),
  };
}

type RevisionParams = { params: Promise<{ revisionId: string }> };

/**
 * Admin moderation of host profile changes (`/api/admin/host-profile-changes/*`). Same rules as the
 * review handlers: `requireAdmin` runs before any input is read.
 */
export function createProfileModerationHandlers(deps: HostReviewDeps) {
  function decide(kind: ProfileChangeDecision['kind'], route: string) {
    return async (request: Request, { params }: RevisionParams): Promise<Response> => {
      try {
        const admin = await requireAdmin(deps);
        const { revisionId } = await params;
        const body = await readJsonBody(request, MAX_HOST_REVIEW_BODY_BYTES);
        const decision: ProfileChangeDecision =
          kind === 'approve'
            ? { kind, input: parseInput(approveProfileChangeSchema, body) }
            : { kind, input: parseInput(rejectProfileChangeSchema, body) };
        return jsonData(await decideProfileChange(deps, admin, revisionId, decision));
      } catch (error) {
        return toErrorResponse(error, route);
      }
    };
  }

  return {
    async list(request: Request): Promise<Response> {
      try {
        const admin = await requireAdmin(deps);
        const query = parseInput(profileChangeListQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
        return jsonData(await listProfileChanges(deps, admin, query));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/admin/host-profile-changes');
      }
    },

    async getOne(_request: Request, { params }: RevisionParams): Promise<Response> {
      try {
        const admin = await requireAdmin(deps);
        const { revisionId } = await params;
        return jsonData(await getProfileChange(deps, admin, revisionId));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/admin/host-profile-changes/[revisionId]');
      }
    },

    approve: decide('approve', 'POST /api/admin/host-profile-changes/[revisionId]/approve'),
    reject: decide('reject', 'POST /api/admin/host-profile-changes/[revisionId]/reject'),
  };
}
