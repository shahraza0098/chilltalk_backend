import { describeError, logger } from '@/lib/logger';
import type { DeviceStore } from './device-store';

/**
 * Sends push notifications through Expo's push service, which delivers them with Firebase Cloud
 * Messaging (Android) and APNs (iOS) using the credentials stored on EAS. The backend holds no
 * Firebase key; `EXPO_ACCESS_TOKEN` is only needed if "enhanced push security" is enabled on Expo.
 *
 * Delivery is best effort: failures are logged, never thrown to the caller, and tokens Expo reports
 * as `DeviceNotRegistered` are deactivated.
 */

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const MAX_BATCH = 100;

export type PushMessage = {
  to: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  /** Android notification channel created by the app. */
  channelId: string;
  priority: 'high' | 'normal';
  /** Seconds the push service keeps trying; after that the message is dropped, never delivered late. */
  ttl: number;
  sound?: 'default' | null;
};

type Ticket = { status: 'ok'; id: string } | { status: 'error'; message: string; details?: { error?: string } };

export interface PushSender {
  send(messages: PushMessage[]): Promise<void>;
}

export function createExpoPushSender(deps: { devices: DeviceStore; accessToken?: string; fetch?: typeof fetch }): PushSender {
  const doFetch = deps.fetch ?? fetch;
  return {
    async send(messages) {
      for (let i = 0; i < messages.length; i += MAX_BATCH) {
        const batch = messages.slice(i, i + MAX_BATCH);
        try {
          const response = await doFetch(EXPO_PUSH_URL, {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              ...(deps.accessToken ? { Authorization: `Bearer ${deps.accessToken}` } : {}),
            },
            body: JSON.stringify(batch),
          });
          const json = (await response.json().catch(() => null)) as { data?: Ticket[]; errors?: unknown } | null;
          if (!response.ok || !Array.isArray(json?.data)) {
            logger.warn('Push send rejected', { status: response.status, count: batch.length });
            continue;
          }
          const dead = json.data.flatMap((ticket, index) =>
            ticket.status === 'error' && ticket.details?.error === 'DeviceNotRegistered' ? [batch[index]!.to] : [],
          );
          const failed = json.data.filter((ticket) => ticket.status === 'error').length;
          if (dead.length > 0) await deps.devices.deactivateTokens(dead);
          if (failed > 0) logger.warn('Some push messages failed', { failed, deactivated: dead.length });
        } catch (error) {
          logger.warn('Push send failed', describeError(error));
        }
      }
    },
  };
}

export const noopPushSender: PushSender = { async send() {} };

/** `PUSH_NOTIFICATIONS=off` disables sending (e.g. in tests); `EXPO_ACCESS_TOKEN` is optional. */
export function pushSenderFromEnv(env: Readonly<Record<string, string | undefined>>, devices: DeviceStore): PushSender {
  if (env.PUSH_NOTIFICATIONS === 'off') return noopPushSender;
  return createExpoPushSender({ devices, accessToken: env.EXPO_ACCESS_TOKEN || undefined });
}
