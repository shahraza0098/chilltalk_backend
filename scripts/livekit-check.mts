// Checks the LiveKit settings in .env against the real LiveKit server: creates a test room, lists it,
// issues a participant token, deletes the room. Prints no secrets or tokens.
import 'dotenv/config';
import { RoomServiceClient } from 'livekit-server-sdk';
import { mediaFromEnv } from '@/server/calls/media';

const media = mediaFromEnv(process.env);
if (!media.configured) {
  console.error('LiveKit is not configured (LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET)');
  process.exit(1);
}
const rooms = new RoomServiceClient(process.env.LIVEKIT_URL!.replace(/^ws/, 'http'), process.env.LIVEKIT_API_KEY!, process.env.LIVEKIT_API_SECRET!);
const room = `chilltalk_call_healthcheck${Date.now().toString(36)}`;
try {
  console.log('server:', new URL(media.url).host);
  await media.ensureRoom(room, JSON.stringify({ healthcheck: true }));
  const listed = await rooms.listRooms([room]);
  console.log('room created and listed:', listed.length === 1 && listed[0]!.name === room, '| max participants:', listed[0]?.maxParticipants);
  const token = await media.createToken({ identity: 'healthcheck', name: 'Health check', room, callType: 'AUDIO', metadata: '{}' });
  const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString());
  console.log('token issued for room:', claims.video?.room === room, '| ttl seconds:', claims.exp - claims.nbf, '| sources:', claims.video?.canPublishSources?.join(','));
} catch (error) {
  console.error('LiveKit check failed:', (error as Error).message);
  process.exitCode = 1;
} finally {
  await media.deleteRoom(room).catch(() => undefined);
  const after = await rooms.listRooms([room]).catch(() => []);
  console.log('room deleted:', after.length === 0);
}
