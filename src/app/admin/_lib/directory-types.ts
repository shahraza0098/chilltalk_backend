import type { getUser, listAuditLog, listUsers } from '@/server/admin-directory/directory';

/**
 * Response shapes of the admin directory endpoints (users, audit log), taken from the server
 * functions that build them (type-only imports: no server code reaches the browser).
 */

export type AdminUserList = Awaited<ReturnType<typeof listUsers>>;
export type AdminUserListItem = AdminUserList['items'][number];
export type AdminUserDetail = Awaited<ReturnType<typeof getUser>>;
export type AdminUserCall = AdminUserDetail['calls']['recent'][number];

export type AdminAuditPage = Awaited<ReturnType<typeof listAuditLog>>;
export type AdminAuditEntry = AdminAuditPage['items'][number];
