import { parseInput, readJsonBody } from '@/lib/api/request';
import { jsonData, toErrorResponse } from '@/lib/api/response';
import { requireAdmin, type AdminAccessDeps } from '@/server/admin/admin-access';
import { createPricingSchema } from './pricing-rules';
import { createPricingVersion, getAdminPricing, getPublicPricing, type PricingDeps } from './pricing';

export const MAX_PRICING_BODY_BYTES = 4 * 1024;

/** `GET /api/pricing`: current rates in coins, for any signed-in user. */
export function createPricingHandlers(deps: PricingDeps & { requireClerkUserId: () => Promise<string> }) {
  return {
    async get(): Promise<Response> {
      try {
        await deps.requireClerkUserId();
        return jsonData(await getPublicPricing(deps));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/pricing');
      }
    },
  };
}

/** `GET` / `POST /api/admin/pricing`. `requireAdmin` runs before any input is read. */
export function createAdminPricingHandlers(deps: AdminAccessDeps & PricingDeps) {
  return {
    async get(): Promise<Response> {
      try {
        await requireAdmin(deps);
        return jsonData(await getAdminPricing(deps));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/admin/pricing');
      }
    },

    async create(request: Request): Promise<Response> {
      try {
        const admin = await requireAdmin(deps);
        const input = parseInput(createPricingSchema, await readJsonBody(request, MAX_PRICING_BODY_BYTES));
        return jsonData(await createPricingVersion(deps, admin, input), 201);
      } catch (error) {
        return toErrorResponse(error, 'POST /api/admin/pricing');
      }
    },
  };
}
