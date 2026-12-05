import { createHash, timingSafeEqual } from 'node:crypto';
import { parseInput, readJsonBody } from '@/lib/api/request';
import { ApiError, jsonData, toErrorResponse } from '@/lib/api/response';
import { logger } from '@/lib/logger';
import { handleMediaEvent, sweepCalls } from './call-engine';
import {
  acceptCall,
  cancelCall,
  endCall,
  getCall,
  getCurrentCall,
  historyQuerySchema,
  issueCallToken,
  listCallHistory,
  rejectCall,
  requestCall,
  requestCallSchema,
  type CallDeps,
} from './calls';

export const MAX_CALL_BODY_BYTES = 2 * 1024;
export const MAX_MEDIA_WEBHOOK_BYTES = 64 * 1024;
export const MIN_SWEEP_SECRET_LENGTH = 32;

type Params = { params: Promise<{ callId: string }> };

/** Customer and host call handlers (`/api/calls/*`). The caller is always the Clerk session's user. */
export function createCallHandlers(deps: CallDeps & { requireClerkUserId: () => Promise<string> }) {
  function action(route: string, run: (clerkUserId: string, callId: string) => Promise<unknown>) {
    return async (_request: Request, { params }: Params): Promise<Response> => {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const { callId } = await params;
        return jsonData(await run(clerkUserId, callId));
      } catch (error) {
        return toErrorResponse(error, route);
      }
    };
  }

  return {
    async request(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const input = parseInput(requestCallSchema, await readJsonBody(request, MAX_CALL_BODY_BYTES));
        return jsonData(await requestCall(deps, clerkUserId, input), 201);
      } catch (error) {
        return toErrorResponse(error, 'POST /api/calls');
      }
    },
    async current(): Promise<Response> {
      try {
        return jsonData(await getCurrentCall(deps, await deps.requireClerkUserId()));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/calls/current');
      }
    },
    async history(request: Request): Promise<Response> {
      try {
        const clerkUserId = await deps.requireClerkUserId();
        const query = parseInput(historyQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
        return jsonData(await listCallHistory(deps, clerkUserId, query));
      } catch (error) {
        return toErrorResponse(error, 'GET /api/calls/history');
      }
    },
    get: action('GET /api/calls/[callId]', (c, id) => getCall(deps, c, id)),
    accept: action('POST /api/calls/[callId]/accept', (c, id) => acceptCall(deps, c, id)),
    reject: action('POST /api/calls/[callId]/reject', (c, id) => rejectCall(deps, c, id)),
    cancel: action('POST /api/calls/[callId]/cancel', (c, id) => cancelCall(deps, c, id)),
    end: action('POST /api/calls/[callId]/end', (c, id) => endCall(deps, c, id)),
    token: action('POST /api/calls/[callId]/token', (c, id) => issueCallToken(deps, c, id)),
  };
}

async function readText(request: Request, maxBytes: number): Promise<string> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  const text = await request.text();
  if (Buffer.byteLength(text) > maxBytes) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  return text;
}

/**
 * `POST /api/webhooks/livekit`. Authenticated by LiveKit's signature (a JWT signed with the API
 * secret carrying the body's SHA-256), verified over the raw body before anything is parsed.
 */
export function createMediaWebhookHandler(deps: CallDeps) {
  return async (request: Request): Promise<Response> => {
    try {
      const body = await readText(request, MAX_MEDIA_WEBHOOK_BYTES);
      const event = await deps.media.verifyWebhook(body, request.headers.get('authorization'));
      if (event === null) {
        logger.warn('LiveKit webhook rejected');
        throw new ApiError(401, 'WEBHOOK_REJECTED', 'Invalid webhook signature.');
      }
      return jsonData({ received: true, outcome: await handleMediaEvent(deps, event) });
    } catch (error) {
      return toErrorResponse(error, 'POST /api/webhooks/livekit');
    }
  };
}

/**
 * `POST /api/internal/calls/sweep`: one recovery sweep, for a scheduler when the BullMQ worker is not
 * running. Bearer `CALLS_SWEEP_SECRET` (32+ characters), compared in constant time; 503 until set.
 */
export function createCallSweepHandler(deps: CallDeps & { sweepSecret: () => string | undefined }) {
  return async (request: Request): Promise<Response> => {
    try {
      const secret = deps.sweepSecret();
      if (!secret || secret.length < MIN_SWEEP_SECRET_LENGTH) throw new ApiError(503, 'SERVICE_MISCONFIGURED', 'The call sweep is not configured.');
      const presented = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
      const expected = createHash('sha256').update(secret).digest();
      const actual = createHash('sha256').update(presented).digest();
      if (!timingSafeEqual(expected, actual)) throw new ApiError(401, 'UNAUTHENTICATED', 'Invalid credentials.');
      return jsonData(await sweepCalls(deps));
    } catch (error) {
      return toErrorResponse(error, 'POST /api/internal/calls/sweep');
    }
  };
}
