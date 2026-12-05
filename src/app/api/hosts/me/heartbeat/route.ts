import { availabilityHandlers } from '@/server/marketplace-routes';

export const POST = availabilityHandlers.heartbeat;
export const DELETE = availabilityHandlers.offline;
