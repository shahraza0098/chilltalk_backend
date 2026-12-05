import { customerPaymentHandlers } from '@/server/payments-routes';

/** Development-only test checkout; answers 404 unless ENABLE_DUMMY_PAYMENTS=true outside production. */
export const POST = customerPaymentHandlers.simulateCheckout;
