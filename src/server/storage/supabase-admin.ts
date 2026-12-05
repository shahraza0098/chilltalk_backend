import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@/lib/api/response';
import { logger } from '@/lib/logger';

/**
 * The one server-side Supabase client, authenticated with the service-role (secret) key.
 *
 * Server-only: this module is imported exclusively from route handlers and server modules. The
 * key is read from `SUPABASE_SERVICE_ROLE_KEY` (never a `NEXT_PUBLIC_` variable), so it is not
 * bundled for the browser and is never sent to the mobile app.
 */

let client: SupabaseClient | null = null;

export function supabaseAdmin(): SupabaseClient {
  if (client !== null) return client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    logger.error('Supabase storage is not configured: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing');
    throw new ApiError(500, 'SERVICE_MISCONFIGURED', 'File storage is not configured.');
  }
  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return client;
}
