import { parseInput, readJsonBody } from '@/lib/api/request';
import { jsonData, toErrorResponse } from '@/lib/api/response';
import { registerDevice, registerDeviceSchema, unregisterDevice, unregisterDeviceSchema, type DeviceDeps } from './devices';

export const MAX_DEVICE_BODY_BYTES = 1024;

/** Handlers for `/api/users/me/devices`. The caller is the Clerk session's user; no user id is read from the request. */
export function createDeviceHandlers(deps: DeviceDeps & { requireClerkUserId: () => Promise<string> }) {
  return {
    async register(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const input = parseInput(registerDeviceSchema, await readJsonBody(request, MAX_DEVICE_BODY_BYTES));
        return jsonData(await registerDevice(deps, clerkUserId, input));
      } catch (error) {
        return toErrorResponse(error, 'POST /api/users/me/devices');
      }
    },
    async unregister(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const input = parseInput(unregisterDeviceSchema, await readJsonBody(request, MAX_DEVICE_BODY_BYTES));
        return jsonData(await unregisterDevice(deps, clerkUserId, input));
      } catch (error) {
        return toErrorResponse(error, 'DELETE /api/users/me/devices');
      }
    },
  };
}
