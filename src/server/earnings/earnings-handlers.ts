import { parseInput } from '@/lib/api/request';
import { jsonData, toErrorResponse } from '@/lib/api/response';
import { requireAdmin } from '@/server/admin/admin-access';
import type { HostAccessDeps } from '@/server/hosts/host-access';
import {
  earningsRangeSchema,
  getEarningsOverview,
  getHostEarningsForAdmin,
  getMyEarnings,
  hostEarningsQuerySchema,
  hostTotalsQuerySchema,
  listHostEarningTotals,
  reconcileEarnings,
  reconcileQuerySchema,
  type AdminEarningsDeps,
  type EarningsDeps,
} from './earnings';

type Params<K extends string> = { params: Promise<Record<K, string>> };
const query = (request: Request) => Object.fromEntries(new URL(request.url).searchParams);

/** `GET /api/hosts/me/earnings`. */
export function createHostEarningsHandlers(deps: EarningsDeps & HostAccessDeps & { requireClerkUserId: () => Promise<string> }) {
  return {
    async getMine(): Promise<Response> {
      try {
        return jsonData(await getMyEarnings(deps, await deps.requireClerkUserId()));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/hosts/me/earnings');
      }
    },
  };
}

/** Admin earnings reports (`/api/admin/earnings/*`). `requireAdmin` runs before any input is read. */
export function createAdminEarningsHandlers(deps: AdminEarningsDeps) {
  function admin<P extends string>(route: string, run: (input: Record<string, string>, params: Record<P, string>) => Promise<unknown>) {
    return async (request: Request, context?: Params<P>): Promise<Response> => {
      try {
        await requireAdmin(deps);
        const params = context ? await context.params : ({} as Record<P, string>);
        return jsonData(await run(query(request), params));
      } catch (error) {
        return toErrorResponse(error, route);
      }
    };
  }
  return {
    overview: admin('GET /api/admin/earnings', (input) => getEarningsOverview(deps, parseInput(earningsRangeSchema, input))),
    hosts: admin('GET /api/admin/earnings/hosts', (input) => listHostEarningTotals(deps, parseInput(hostTotalsQuerySchema, input))),
    host: admin<'hostId'>('GET /api/admin/earnings/hosts/[hostId]', (input, p) => getHostEarningsForAdmin(deps, p.hostId, parseInput(hostEarningsQuerySchema, input))),
    reconcile: admin('GET /api/admin/earnings/reconcile', (input) => reconcileEarnings(deps, parseInput(reconcileQuerySchema, input))),
  };
}
