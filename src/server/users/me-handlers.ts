import { parseInput, readJsonBody } from '@/lib/api/request';
import { jsonData, toErrorResponse } from '@/lib/api/response';
import {
  getOrProvisionUser,
  profileUpdateSchema,
  toUserResponse,
  updateUserProfile,
  type UserProfileDeps,
} from './user-profile';

export const MAX_BODY_BYTES = 4 * 1024;

export type MeHandlerDeps = UserProfileDeps & {
  /** Resolves the signed-in caller's Clerk id or throws a 401 `ApiError`. */
  requireClerkUserId: () => Promise<string>;
};

/**
 * Handlers for `/api/users/me`. The caller is always identified by their Clerk session;
 * no user id is read from the request.
 */
export function createMeHandlers(deps: MeHandlerDeps) {
  return {
    async GET(): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const user = await getOrProvisionUser(deps, clerkUserId);
        return jsonData(toUserResponse(user));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/users/me');
      }
    },

    async PATCH(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const input = parseInput(profileUpdateSchema, await readJsonBody(request, MAX_BODY_BYTES));
        const user = await updateUserProfile(deps, clerkUserId, input);
        return jsonData(toUserResponse(user));
      } catch (error) {
        return toErrorResponse(error, 'PATCH /api/users/me');
      }
    },
  };
}
