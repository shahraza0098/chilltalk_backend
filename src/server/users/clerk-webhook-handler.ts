import type { WebhookEvent } from '@clerk/nextjs/webhooks';
import type { NextRequest } from 'next/server';
import { ApiError, jsonData, jsonError } from '@/lib/api/response';
import { describeError, logger } from '@/lib/logger';
import { snapshotFromClerkUser } from './clerk-user';
import { deleteClerkUser, syncClerkUser } from './user-sync';
import type { UserStore } from './user-store';

export type ClerkWebhookDeps = {
  store: UserStore;
  /** Verifies the Svix signature and timestamp; throws on any failure. */
  verify: (request: NextRequest) => Promise<WebhookEvent>;
  /** Whether the signing secret is configured. */
  isConfigured: () => boolean;
};

/**
 * Clerk webhook receiver. Nothing in the payload is used until the signature is verified.
 *
 * Status codes drive Clerk's retries: 2xx acknowledges the delivery, anything else is
 * retried. Processing is idempotent, so retries and duplicate deliveries are harmless.
 */
export function createClerkWebhookHandler(deps: ClerkWebhookDeps) {
  return async function POST(request: NextRequest): Promise<Response> {
    if (!deps.isConfigured()) {
      logger.error('Clerk webhook received but CLERK_WEBHOOK_SIGNING_SECRET is not set');
      return jsonError(new ApiError(500, 'SERVICE_MISCONFIGURED', 'Webhook endpoint is not configured.'));
    }

    let event: WebhookEvent;
    try {
      event = await deps.verify(request);
    } catch {
      logger.warn('Rejected Clerk webhook: signature verification failed');
      return jsonError(new ApiError(400, 'INVALID_WEBHOOK', 'Webhook signature verification failed.'));
    }

    // Svix delivery id: safe to log and useful for correlating retries in the Clerk dashboard.
    const deliveryId = request.headers.get('svix-id')?.slice(0, 64);
    const context = { eventType: event.type, deliveryId };

    try {
      switch (event.type) {
        case 'user.created':
        case 'user.updated': {
          const { outcome, user } = await syncClerkUser(deps.store, snapshotFromClerkUser(event.data));
          logger.info('Processed Clerk user event', { ...context, outcome, clerkUserId: user.clerkUserId, userId: user.id });
          break;
        }
        case 'user.deleted': {
          const clerkUserId = event.data.id;
          if (!clerkUserId) {
            logger.warn('Ignored Clerk user.deleted event without a user id', context);
            break;
          }
          const outcome = await deleteClerkUser(deps.store, clerkUserId);
          logger.info('Processed Clerk user event', { ...context, outcome, clerkUserId });
          break;
        }
        default:
          logger.info('Ignored unsubscribed Clerk event', context);
      }
      return jsonData({ received: true });
    } catch (error) {
      logger.error('Clerk webhook processing failed; Clerk will retry', { ...context, ...describeError(error) });
      return jsonError(new ApiError(500, 'INTERNAL_ERROR', 'Webhook processing failed.'));
    }
  };
}
