import { parseInput, readJsonBody } from '@/lib/api/request';
import { jsonData, toErrorResponse } from '@/lib/api/response';
import {
  availabilityUpdateSchema,
  getMyAvailability,
  goOffline,
  recordHeartbeat,
  updateMyAvailability,
  type AvailabilityDeps,
} from './availability';
import { callPreferencesUpdateSchema, getMyCallPreferences, updateMyCallPreferences } from './call-preferences';

export const MAX_AVAILABILITY_BODY_BYTES = 1024;

/**
 * Host availability handlers (`/api/hosts/me/availability`, `/api/hosts/me/heartbeat`,
 * `/api/hosts/me/call-preferences`). The host is the Clerk session's user. The app can change its own settings and presence only; busy/free comes
 * from server-side call code, never from these endpoints.
 */
export function createAvailabilityHandlers(deps: AvailabilityDeps & { requireClerkUserId: () => Promise<string> }) {
  return {
    async getMine(): Promise<Response> {
      try {
        return jsonData(await getMyAvailability(deps, await deps.requireClerkUserId()));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/hosts/me/availability');
      }
    },

    async patchMine(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const input = parseInput(availabilityUpdateSchema, await readJsonBody(request, MAX_AVAILABILITY_BODY_BYTES));
        return jsonData(await updateMyAvailability(deps, clerkUserId, input));
      } catch (error) {
        return toErrorResponse(error, 'PATCH /api/hosts/me/availability');
      }
    },

    async getPreferences(): Promise<Response> {
      try {
        return jsonData(await getMyCallPreferences(deps, await deps.requireClerkUserId()));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/hosts/me/call-preferences');
      }
    },

    async patchPreferences(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const input = parseInput(callPreferencesUpdateSchema, await readJsonBody(request, MAX_AVAILABILITY_BODY_BYTES));
        return jsonData(await updateMyCallPreferences(deps, clerkUserId, input));
      } catch (error) {
        return toErrorResponse(error, 'PATCH /api/hosts/me/call-preferences');
      }
    },

    async heartbeat(): Promise<Response> {
      try {
        return jsonData(await recordHeartbeat(deps, await deps.requireClerkUserId()));
      } catch (error) {
        return toErrorResponse(error, 'POST /api/hosts/me/heartbeat');
      }
    },

    async offline(): Promise<Response> {
      try {
        return jsonData(await goOffline(deps, await deps.requireClerkUserId()));
      } catch (error) {
        return toErrorResponse(error, 'DELETE /api/hosts/me/heartbeat');
      }
    },
  };
}
