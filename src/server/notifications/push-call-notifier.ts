import { describeError, logger } from '@/lib/logger';
import type { CallNotifier, CallSocketEvent } from '@/server/calls/call-signals';
import type { DeviceStore } from './device-store';
import type { PushMessage, PushSender } from './expo-push';

/**
 * Adds push notifications to call notifications, for phones where ChillTalk is not open:
 *
 * - `call:incoming` → a high-priority "Incoming call" push to the host's devices. Its time-to-live is
 *   the remaining ring time, so the push service drops it rather than deliver an expired call.
 * - a call that ended as MISSED → a "Missed call" push to the host only.
 *
 * The socket notifier always runs first and is unaffected; pushes are best effort and never throw.
 * Payloads carry ids and call type only: no customer personal data.
 */

/** Android channel ids; the app creates them with these ids. */
export const INCOMING_CALL_CHANNEL = 'incoming_calls';
export const CALL_UPDATES_CHANNEL = 'call_updates';
const RING_FALLBACK_SECONDS = 45;
const MISSED_TTL_SECONDS = 24 * 60 * 60;

export type CallPushDeps = {
  devices: Pick<DeviceStore, 'activeTokens'>;
  push: PushSender;
  /** The call's customer user id, to tell the host's notification from the customer's. */
  customerIdOf: (callId: string) => Promise<string | null>;
  now?: () => Date;
};

type IncomingPayload = { callId?: unknown; callType?: unknown; free?: unknown; expiresAt?: unknown };
type EndedPayload = { callId?: unknown; status?: unknown };

export class PushCallNotifier implements CallNotifier {
  constructor(
    private readonly inner: CallNotifier,
    private readonly deps: CallPushDeps,
  ) {}

  toUser(userId: string, event: CallSocketEvent, payload: Record<string, unknown>): void {
    this.inner.toUser(userId, event, payload);
    let pending: Promise<void> | null = null;
    if (event === 'call:incoming') pending = this.incoming(userId, payload as IncomingPayload);
    else if (event === 'call:cancelled' && (payload as EndedPayload).status === 'MISSED') pending = this.missed(userId, payload as EndedPayload);
    pending?.catch((error) => logger.warn('Call push failed', { event, ...describeError(error) }));
  }

  private async incoming(userId: string, payload: IncomingPayload): Promise<void> {
    if (typeof payload.callId !== 'string') return;
    const tokens = await this.deps.devices.activeTokens(userId);
    if (tokens.length === 0) return;
    const now = (this.deps.now?.() ?? new Date()).getTime();
    const expiresAt = typeof payload.expiresAt === 'string' ? new Date(payload.expiresAt).getTime() : NaN;
    const ttl = Number.isFinite(expiresAt) ? Math.floor((expiresAt - now) / 1000) : RING_FALLBACK_SECONDS;
    if (ttl <= 0) return;
    const video = payload.callType === 'VIDEO';
    const message = (to: string): PushMessage => ({
      to,
      title: video ? 'Incoming video call' : 'Incoming audio call',
      body: payload.free === true ? 'A customer is calling you (free call). Tap to answer.' : 'A customer is calling you (paid call). Tap to answer.',
      data: { type: 'incoming_call', callId: payload.callId, callType: video ? 'VIDEO' : 'AUDIO', expiresAt: payload.expiresAt ?? null },
      channelId: INCOMING_CALL_CHANNEL,
      priority: 'high',
      ttl,
      sound: 'default',
    });
    await this.deps.push.send(tokens.map(message));
  }

  private async missed(userId: string, payload: EndedPayload): Promise<void> {
    if (typeof payload.callId !== 'string') return;
    // The customer gets the same event; only the host is told they missed a call.
    if ((await this.deps.customerIdOf(payload.callId)) === userId) return;
    const tokens = await this.deps.devices.activeTokens(userId);
    if (tokens.length === 0) return;
    await this.deps.push.send(
      tokens.map((to) => ({
        to,
        title: 'Missed call',
        body: 'You missed a call on ChillTalk. Stay online with the app open to take calls.',
        data: { type: 'missed_call', callId: payload.callId },
        channelId: CALL_UPDATES_CHANNEL,
        priority: 'normal',
        ttl: MISSED_TTL_SECONDS,
        sound: 'default',
      })),
    );
  }
}
