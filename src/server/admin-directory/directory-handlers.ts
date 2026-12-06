import { parseInput } from '@/lib/api/request';
import { jsonData, toErrorResponse } from '@/lib/api/response';
import { requireAdmin, type AdminAccessDeps } from '@/server/admin/admin-access';
import { auditQuerySchema, getUser, listAuditLog, listUsers, userListQuerySchema, type DirectoryDeps } from './directory';

type Params = { params: Promise<{ userId: string }> };

const query = (request: Request) => Object.fromEntries(new URL(request.url).searchParams);

/**
 * Read-only admin directory (`GET /api/admin/users`, `GET /api/admin/users/:userId`,
 * `GET /api/admin/audit-log`). `requireAdmin` runs before any input is read. There are no write
 * handlers: accounts and audit entries are never changed here.
 */
export function createDirectoryHandlers(deps: AdminAccessDeps & DirectoryDeps) {
  return {
    async listUsers(request: Request): Promise<Response> {
      try {
        const admin = await requireAdmin(deps);
        return jsonData(await listUsers(deps, admin, parseInput(userListQuerySchema, query(request))));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/admin/users');
      }
    },

    async getUser(_request: Request, { params }: Params): Promise<Response> {
      try {
        const admin = await requireAdmin(deps);
        const { userId } = await params;
        return jsonData(await getUser(deps, admin, userId));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/admin/users/[userId]');
      }
    },

    async auditLog(request: Request): Promise<Response> {
      try {
        const admin = await requireAdmin(deps);
        return jsonData(await listAuditLog(deps, admin, parseInput(auditQuerySchema, query(request))));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/admin/audit-log');
      }
    },
  };
}
