import { clerkMiddleware } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';
import { ApiError, jsonError } from '@/lib/api/response';
import { logger } from '@/lib/logger';
import { checkAdminMutationOrigin, parseAllowedOrigins } from '@/server/admin/admin-origin-guard';
import { adminSignInPath, isAdminConsolePath } from '@/server/admin/console-paths';

const adminAllowedOrigins = parseAllowedOrigins(process.env.ADMIN_ALLOWED_ORIGINS);

/**
 * Clerk authenticates every matched request (cookie for the web console, Bearer for the mobile app).
 * Two admin-console additions run after it; neither grants access, which stays with `requireAdmin`
 * in every admin handler and in the console layout:
 *
 *  1. Cookie-authenticated `/api/admin/*` mutations must come from this origin (CSRF guard, see
 *     `src/server/admin/admin-origin-guard.ts`). Bearer requests, GETs and non-admin routes are
 *     untouched, so mobile APIs and webhooks behave exactly as before.
 *  2. Signed-out visitors to console pages are sent to `/admin/sign-in`. The sign-in page itself is
 *     excluded (`isAdminConsolePath`), so it can never redirect to itself.
 */
export default clerkMiddleware(async (auth, request) => {
  const { pathname, search } = request.nextUrl;

  const origin = checkAdminMutationOrigin({ method: request.method, pathname, headers: request.headers, allowedOrigins: adminAllowedOrigins });
  if (!origin.ok) {
    logger.warn('Admin mutation rejected by origin guard', { reason: origin.reason, method: request.method, path: pathname });
    return jsonError(new ApiError(403, 'ORIGIN_REJECTED', 'Cross-origin admin requests are not allowed.'));
  }

  if (isAdminConsolePath(pathname)) {
    const { userId } = await auth();
    if (!userId) return NextResponse.redirect(new URL(adminSignInPath(`${pathname}${search}`), request.url));
  }
});

export const config = {
  matcher: [
    // Skip Next.js internals and all static files, unless found in search params
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    // Always run for Clerk's auto-proxy path
    '/__clerk/:path*',
    // Always run for API routes
    '/(api|trpc)(.*)',
  ],
};
