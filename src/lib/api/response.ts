import { unstable_rethrow } from 'next/navigation';
import { describeError, logger } from '@/lib/logger';

/**
 * Consistent JSON envelope for every API route:
 *   success: { "data": ... }
 *   failure: { "error": { "code": "...", "message": "...", "details"?: ... } }
 */

export type ApiErrorCode =
  | 'UNAUTHENTICATED'
  | 'INVALID_JSON'
  | 'PAYLOAD_TOO_LARGE'
  | 'VALIDATION_FAILED'
  | 'USER_NOT_FOUND'
  | 'DATE_OF_BIRTH_LOCKED'
  | 'ACCOUNT_RESTRICTED'
  | 'HOST_REQUIREMENTS_NOT_MET'
  | 'HOST_APPLICATION_EXISTS'
  | 'HOST_APPLICATION_REJECTED'
  | 'HOST_PROFILE_NOT_FOUND'
  | 'HOST_APPLICATION_REQUIRED'
  | 'HOST_NOT_APPROVED'
  | 'HOST_NOT_MONETIZED'
  | 'ADMIN_REQUIRED'
  // A cookie-authenticated admin mutation that did not come from this origin (src/proxy.ts).
  | 'ORIGIN_REJECTED'
  | 'RATE_LIMITED'
  | 'KYC_NOT_EDITABLE'
  | 'KYC_ALREADY_SUBMITTED'
  | 'KYC_INCOMPLETE'
  | 'KYC_DOCUMENTS_NOT_CLEAN'
  | 'KYC_UPLOAD_NOT_FOUND'
  | 'KYC_INVALID_DOCUMENT'
  | 'KYC_DOCUMENT_NOT_FOUND'
  | 'KYC_APPLICATION_NOT_FOUND'
  | 'KYC_DECISION_CONFLICT'
  | 'KYC_SELF_REVIEW_FORBIDDEN'
  | 'HOST_APPLICATION_NOT_FOUND'
  | 'HOST_SELF_REVIEW_FORBIDDEN'
  | 'HOST_DECISION_CONFLICT'
  | 'HOST_APPROVAL_BLOCKED'
  | 'HOST_PROFILE_CHANGE_NOT_FOUND'
  | 'HOST_PROFILE_CHANGE_CONFLICT'
  | 'PROFILE_IMAGE_UPLOAD_NOT_FOUND'
  | 'PROFILE_IMAGE_INVALID'
  | 'PROFILE_IMAGE_NOT_FOUND'
  | 'HOST_NOT_FOUND'
  | 'HOST_NOT_ELIGIBLE'
  | 'DISCOVERY_CONFLICT'
  | 'PRICING_CONFLICT'
  | 'QUALIFICATION_EVENT_REJECTED'
  | 'CALL_NOT_FOUND'
  | 'CALL_NOT_ENDED'
  | 'MONETIZATION_NOT_ELIGIBLE'
  | 'MONETIZATION_NOT_FOUND'
  | 'MONETIZATION_DECISION_CONFLICT'
  | 'MONETIZATION_SELF_REVIEW_FORBIDDEN'
  | 'INSUFFICIENT_COINS'
  | 'WALLET_OPERATION_CONFLICT'
  | 'HOLD_NOT_FOUND'
  | 'WALLET_NOT_FOUND'
  | 'PAYMENTS_DISABLED'
  | 'PACKAGE_NOT_FOUND'
  | 'PACKAGE_UNAVAILABLE'
  | 'PACKAGE_CONFLICT'
  | 'PAYMENT_ORDER_NOT_FOUND'
  | 'PAYMENT_ORDER_CONFLICT'
  | 'REFUND_NOT_ALLOWED'
  | 'REFUND_CONFLICT'
  | 'WEBHOOK_REJECTED'
  | 'RETRY_LATER'
  | 'CALL_CONFLICT'
  | 'CALL_NOT_ALLOWED'
  | 'CALLS_UNAVAILABLE'
  | 'BILLING_MODE_CHANGED'
  | 'MONETIZATION_NOT_ACTIVE'
  | 'DUMMY_PAYMENTS_DISABLED'
  | 'INVALID_WEBHOOK'
  | 'UPSTREAM_UNAVAILABLE'
  | 'SERVICE_MISCONFIGURED'
  | 'INTERNAL_ERROR';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export function jsonData<T>(data: T, status = 200): Response {
  return Response.json({ data }, { status, headers: NO_STORE });
}

export function jsonError(error: ApiError): Response {
  const body = {
    error: {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    },
  };
  return Response.json(body, { status: error.status, headers: NO_STORE });
}

/**
 * Converts any thrown value into an API response. Expected failures are `ApiError`s;
 * everything else is logged without its message and reported as a generic 500.
 */
export function toErrorResponse(error: unknown, route: string): Response {
  // Let Next.js handle its own control-flow errors (e.g. the dynamic-usage signal that `auth()` /
  // `headers()` raise while a route is probed for prerendering) instead of reporting them as 500s.
  unstable_rethrow(error);
  if (error instanceof ApiError) return jsonError(error);
  logger.error('Unhandled API error', { route, ...describeError(error) });
  return jsonError(new ApiError(500, 'INTERNAL_ERROR', 'Something went wrong. Please try again.'));
}
