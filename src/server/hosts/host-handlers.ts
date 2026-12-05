import { parseInput, readJsonBody } from '@/lib/api/request';
import { jsonData, toErrorResponse } from '@/lib/api/response';
import {
  confirmProfileImage,
  profileImageConfirmSchema,
  profileImageUploadSchema,
  requestProfileImageUpload,
  type ProfileImageDeps,
} from './profile-images';
import {
  applyForHost,
  getMyHost,
  hostApplicationSchema,
  hostProfileUpdateSchema,
  updateMyHost,
  withdrawProfileChanges,
} from './host-profile';

export const MAX_HOST_BODY_BYTES = 8 * 1024;

export type HostHandlerDeps = ProfileImageDeps & {
  /** Resolves the signed-in caller's Clerk id or throws a 401 `ApiError`. */
  requireClerkUserId: () => Promise<string>;
};

/**
 * Handlers for `/api/hosts/apply` and `/api/hosts/me`. The caller is always identified by their
 * Clerk session; no user or host id is read from the request, so a caller can only reach their
 * own host profile.
 */
export function createHostHandlers(deps: HostHandlerDeps) {
  return {
    async apply(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const input = parseInput(hostApplicationSchema, await readJsonBody(request, MAX_HOST_BODY_BYTES));
        return jsonData(await applyForHost(deps, clerkUserId, input), 201);
      } catch (error) {
        return toErrorResponse(error, 'POST /api/hosts/apply');
      }
    },

    async getMe(): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        return jsonData(await getMyHost(deps, clerkUserId));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/hosts/me');
      }
    },

    async profileImageUploadUrl(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const input = parseInput(profileImageUploadSchema, await readJsonBody(request, MAX_HOST_BODY_BYTES));
        return jsonData(await requestProfileImageUpload(deps, clerkUserId, input), 201);
      } catch (error) {
        return toErrorResponse(error, 'POST /api/hosts/profile-image/upload-url');
      }
    },

    async confirmProfileImage(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const { storagePath } = parseInput(profileImageConfirmSchema, await readJsonBody(request, MAX_HOST_BODY_BYTES));
        return jsonData(await confirmProfileImage(deps, clerkUserId, storagePath), 201);
      } catch (error) {
        return toErrorResponse(error, 'POST /api/hosts/profile-image/confirm');
      }
    },

    async withdrawChanges(): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        return jsonData(await withdrawProfileChanges(deps, clerkUserId));
      } catch (error) {
        return toErrorResponse(error, 'DELETE /api/hosts/me/profile-changes');
      }
    },

    async patchMe(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const input = parseInput(hostProfileUpdateSchema, await readJsonBody(request, MAX_HOST_BODY_BYTES));
        return jsonData(await updateMyHost(deps, clerkUserId, input));
      } catch (error) {
        return toErrorResponse(error, 'PATCH /api/hosts/me');
      }
    },
  };
}
