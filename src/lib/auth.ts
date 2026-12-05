import { auth } from '@clerk/nextjs/server';
import { ApiError } from '@/lib/api/response';

/**
 * Returns the Clerk user id of the signed-in caller, or throws a 401 `ApiError`.
 * The id comes from Clerk's verified session token, never from the request body or query.
 */
export async function requireClerkUserId(): Promise<string> {
  const { userId } = await auth();
  if (!userId) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
  return userId;
}

/** The parts of a verified Clerk session that authorization decisions use. */
export type ClerkSession = {
  userId: string;
  sessionId: string | null;
};

/**
 * The signed-in caller's verified session, or a 401 `ApiError`. Everything here comes from the
 * session token Clerk signed and the SDK verified; nothing is read from the request body, query,
 * or user-editable metadata.
 */
export async function requireClerkSession(): Promise<ClerkSession> {
  const { userId, sessionId } = await auth();
  if (!userId) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
  return { userId, sessionId: sessionId ?? null };
}
