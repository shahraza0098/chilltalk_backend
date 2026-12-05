import type { UserJSON } from '@clerk/nextjs/server';

/** Clerk's raw user JSON, as carried by `user.created` / `user.updated` and returned by the Backend API. */
export type ClerkUserJSON = UserJSON;

/** The subset of a Clerk user that this app mirrors into its database. */
export type ClerkUserSnapshot = {
  clerkUserId: string;
  name: string;
  email: string | null;
  phone: string | null;
  /** Clerk's `updated_at`; used to discard deliveries older than what is stored. */
  clerkUpdatedAt: Date;
};

export const NAME_MAX_LENGTH = 100;
export const FALLBACK_NAME = 'User';

const CONTROL_CHARACTERS = /[\p{Cc}\p{Cf}]/gu;

/** NFC-normalizes, strips control/format characters and collapses whitespace. */
export function normalizeName(raw: string): string {
  return raw.normalize('NFC').replace(CONTROL_CHARACTERS, ' ').replace(/\s+/g, ' ').trim();
}

function truncate(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join('').trimEnd();
}

export function displayNameFromClerk(user: Pick<ClerkUserJSON, 'first_name' | 'last_name' | 'username'>): string {
  const fullName = normalizeName([user.first_name, user.last_name].filter(Boolean).join(' '));
  const name = fullName || normalizeName(user.username ?? '');
  return truncate(name || FALLBACK_NAME, NAME_MAX_LENGTH);
}

/**
 * Splits a display name into Clerk's first/last name fields so that
 * `displayNameFromClerk` reproduces the same string when the change syncs back.
 */
export function splitDisplayName(name: string): { firstName: string; lastName: string } {
  const [firstName = '', ...rest] = name.split(' ');
  return { firstName, lastName: rest.join(' ') };
}

/** Only a verified primary identifier is trusted; Clerk guarantees those are unique per instance. */
function primaryVerifiedEmail(user: ClerkUserJSON): string | null {
  const primary = user.email_addresses.find((e) => e.id === user.primary_email_address_id);
  if (!primary || primary.verification?.status !== 'verified') return null;
  return primary.email_address.trim().toLowerCase() || null;
}

function primaryVerifiedPhone(user: ClerkUserJSON): string | null {
  const primary = user.phone_numbers.find((p) => p.id === user.primary_phone_number_id);
  if (!primary || primary.verification?.status !== 'verified') return null;
  return primary.phone_number.trim() || null;
}

export function snapshotFromClerkUser(user: ClerkUserJSON): ClerkUserSnapshot {
  if (typeof user.id !== 'string' || user.id.length === 0) throw new Error('Clerk user payload has no id');
  if (!Number.isFinite(user.updated_at)) throw new Error('Clerk user payload has no updated_at');
  return {
    clerkUserId: user.id,
    name: displayNameFromClerk(user),
    email: primaryVerifiedEmail(user),
    phone: primaryVerifiedPhone(user),
    clerkUpdatedAt: new Date(user.updated_at),
  };
}
