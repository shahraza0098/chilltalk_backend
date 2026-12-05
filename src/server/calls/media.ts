import { AccessToken, RoomServiceClient, TrackSource, WebhookReceiver } from 'livekit-server-sdk';
import { TOKEN_TTL_SECONDS } from './call-rules';

/**
 * The media service contract (LiveKit). The API secret stays on the server: clients receive only
 * the websocket URL and a short-lived participant token for one room.
 */

export type MediaWebhookEvent = {
  id: string;
  event: string;
  roomName: string | null;
  participantIdentity: string | null;
  occurredAt: Date;
};

export interface MediaService {
  /** Whether LiveKit credentials are configured. */
  readonly configured: boolean;
  /** Public websocket URL the apps connect to. */
  readonly url: string;
  /** Creates the room if it does not exist (idempotent). */
  ensureRoom(name: string, metadata: string): Promise<void>;
  /** Closes the room and disconnects everyone; missing rooms are ignored. */
  deleteRoom(name: string): Promise<void>;
  createToken(input: { identity: string; name: string; room: string; callType: 'AUDIO' | 'VIDEO'; metadata: string }): Promise<string>;
  /** Verifies the webhook signature against the raw body; null when it does not verify. */
  verifyWebhook(rawBody: string, authorization: string | null): Promise<MediaWebhookEvent | null>;
}

export class LiveKitMediaService implements MediaService {
  readonly configured = true;
  private readonly rooms: RoomServiceClient;
  private readonly receiver: WebhookReceiver;

  constructor(
    readonly url: string,
    private readonly apiKey: string,
    private readonly apiSecret: string,
  ) {
    // The REST API lives on the same host as the websocket URL.
    this.rooms = new RoomServiceClient(url.replace(/^ws/, 'http'), apiKey, apiSecret);
    this.receiver = new WebhookReceiver(apiKey, apiSecret);
  }

  async ensureRoom(name: string, metadata: string): Promise<void> {
    // createRoom returns the existing room when the name is taken.
    await this.rooms.createRoom({ name, emptyTimeout: 60, departureTimeout: 30, maxParticipants: 2, metadata });
  }

  async deleteRoom(name: string): Promise<void> {
    try {
      await this.rooms.deleteRoom(name);
    } catch (error) {
      if (!/not.?found|404/i.test((error as Error).message ?? '')) throw error;
    }
  }

  async createToken(input: { identity: string; name: string; room: string; callType: 'AUDIO' | 'VIDEO'; metadata: string }): Promise<string> {
    const token = new AccessToken(this.apiKey, this.apiSecret, { identity: input.identity, name: input.name, metadata: input.metadata, ttl: TOKEN_TTL_SECONDS });
    token.addGrant({
      room: input.room,
      roomJoin: true,
      roomCreate: false,
      roomAdmin: false,
      roomList: false,
      canSubscribe: true,
      canPublish: true,
      canPublishData: false,
      canUpdateOwnMetadata: false,
      // Audio calls cannot publish a camera or screen.
      canPublishSources: input.callType === 'AUDIO' ? [TrackSource.MICROPHONE] : [TrackSource.MICROPHONE, TrackSource.CAMERA],
    });
    return token.toJwt();
  }

  async verifyWebhook(rawBody: string, authorization: string | null): Promise<MediaWebhookEvent | null> {
    if (!authorization) return null;
    try {
      // LiveKit sends the bare JWT; tolerate a "Bearer " prefix added by proxies.
      const event = await this.receiver.receive(rawBody, authorization.replace(/^Bearer\s+/i, ''));
      return {
        id: event.id,
        event: event.event,
        roomName: event.room?.name ?? null,
        participantIdentity: event.participant?.identity ?? null,
        occurredAt: new Date(Number(event.createdAt) * 1000),
      };
    } catch {
      return null;
    }
  }
}

/** Used when LiveKit is not configured: calls cannot be accepted, and webhooks are refused. */
export const unconfiguredMedia: MediaService = {
  configured: false,
  url: '',
  async ensureRoom() {
    throw new Error('LiveKit is not configured');
  },
  async deleteRoom() {},
  async createToken() {
    throw new Error('LiveKit is not configured');
  },
  async verifyWebhook() {
    return null;
  },
};

export function mediaFromEnv(env: Record<string, string | undefined>): MediaService {
  const url = env.LIVEKIT_URL?.trim();
  const key = env.LIVEKIT_API_KEY?.trim();
  const secret = env.LIVEKIT_API_SECRET?.trim();
  if (!url || !key || !secret || !/^wss?:\/\//.test(url)) return unconfiguredMedia;
  return new LiveKitMediaService(url, key, secret);
}
