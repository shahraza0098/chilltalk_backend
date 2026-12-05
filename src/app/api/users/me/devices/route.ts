import { deviceHandlers } from '@/server/notifications-routes';

export const POST = deviceHandlers.register;
export const DELETE = deviceHandlers.unregister;
