import { verifyWebhook } from '@clerk/nextjs/webhooks';
import { createClerkWebhookHandler } from '@/server/users/clerk-webhook-handler';
import { prismaUserStore } from '@/server/users/user-store';

// verifyWebhook reads CLERK_WEBHOOK_SIGNING_SECRET.
export const POST = createClerkWebhookHandler({
  store: prismaUserStore,
  verify: (request) => verifyWebhook(request),
  isConfigured: () => Boolean(process.env.CLERK_WEBHOOK_SIGNING_SECRET),
});
