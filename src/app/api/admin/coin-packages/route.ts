import { adminPaymentHandlers } from '@/server/payments-routes';

export const GET = adminPaymentHandlers.listPackages;
export const POST = adminPaymentHandlers.createPackage;
