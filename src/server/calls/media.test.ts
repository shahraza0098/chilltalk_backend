import { createHash } from 'node:crypto';
import { AccessToken, TrackSource } from 'livekit-server-sdk';
import { describe, expect, it } from 'vitest';
import { LiveKitMediaService, mediaFromEnv } from './media';

// Real LiveKit SDK, no network: token signing and webhook verification are local cryptography.
const KEY = 'APItestkey';
const SECRET = 'test-livekit-secret-that-is-long-enough-0123456789';
const media = new LiveKitMediaService('wss://example.livekit.test', KEY, SECRET);

function claimsOf(jwt: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString());
}

/** Signs a webhook body exactly as LiveKit does: a JWT from the API key/secret carrying the body's SHA-256. */
async function signWebhook(body: string, secret = SECRET): Promise<string> {
  const token = new AccessToken(KEY, secret);
  token.sha256 = createHash('sha256').update(body).digest('base64');
  return `Bearer ${await token.toJwt()}`;
}

describe('LiveKit tokens', () => {
  it('grants one room, short-lived, with audio-only publishing for audio calls', async () => {
    const jwt = await media.createToken({ identity: 'user_1', name: 'Asha', room: 'chilltalk_call_abc', callType: 'AUDIO', metadata: '{"callId":"abc"}' });
    const claims = claimsOf(jwt);
    expect(claims).toMatchObject({ sub: 'user_1', iss: KEY, name: 'Asha', metadata: '{"callId":"abc"}' });
    expect((claims.exp as number) - (claims.nbf as number)).toBe(600);
    const video = claims.video as Record<string, unknown>;
    expect(video).toMatchObject({ room: 'chilltalk_call_abc', roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: false });
    expect(video.roomCreate).toBeFalsy();
    expect(video.roomAdmin).toBeFalsy();
    expect(video.canPublishSources).toEqual(['microphone']);
  });

  it('lets video calls publish the camera too', async () => {
    const claims = claimsOf(await media.createToken({ identity: 'u', name: 'n', room: 'r', callType: 'VIDEO', metadata: '{}' }));
    expect((claims.video as { canPublishSources: string[] }).canPublishSources).toEqual(['microphone', 'camera']);
    expect(TrackSource.CAMERA).toBeDefined();
  });
});

describe('LiveKit webhook verification', () => {
  const body = JSON.stringify({ id: 'EV_1', event: 'participant_joined', room: { name: 'chilltalk_call_abc' }, participant: { identity: 'user_1' }, createdAt: '1795000000' });

  it('accepts a correctly signed event and reads the participant and room', async () => {
    const event = await media.verifyWebhook(body, await signWebhook(body));
    expect(event).toEqual({ id: 'EV_1', event: 'participant_joined', roomName: 'chilltalk_call_abc', participantIdentity: 'user_1', occurredAt: new Date(1795000000 * 1000) });
  });

  it('refuses a missing signature, another key, and a body changed after signing', async () => {
    expect(await media.verifyWebhook(body, null)).toBeNull();
    expect(await media.verifyWebhook(body, await signWebhook(body, 'another-secret-that-is-long-enough-000000000000'))).toBeNull();
    expect(await media.verifyWebhook(body.replace('user_1', 'user_2'), await signWebhook(body))).toBeNull();
  });

  it('is off without complete configuration', () => {
    expect(mediaFromEnv({}).configured).toBe(false);
    expect(mediaFromEnv({ LIVEKIT_URL: 'https://x', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's' }).configured).toBe(false);
    expect(mediaFromEnv({ LIVEKIT_URL: 'wss://x.livekit.cloud', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's' }).configured).toBe(true);
  });
});
