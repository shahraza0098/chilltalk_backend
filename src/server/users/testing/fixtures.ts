import type { ClerkUserJSON } from '../clerk-user';

type ClerkUserOverrides = {
  id?: string;
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
  email?: string | null;
  emailVerified?: boolean;
  phone?: string | null;
  updatedAt?: number;
};

/** Builds a Clerk user payload shaped like the `data` of a `user.created` / `user.updated` event. */
export function clerkUser(overrides: ClerkUserOverrides = {}): ClerkUserJSON {
  const {
    id = 'user_clerk_1',
    firstName = 'Asha',
    lastName = 'Rao',
    username = null,
    email = 'asha@example.com',
    emailVerified = true,
    phone = null,
    updatedAt = Date.parse('2026-11-01T10:00:00.000Z'),
  } = overrides;

  const verification = (verified: boolean) => ({
    object: 'verification',
    id: '',
    status: verified ? 'verified' : 'unverified',
    strategy: 'email_code',
    attempts: null,
    expire_at: null,
  });

  return {
    object: 'user',
    id,
    username,
    first_name: firstName,
    last_name: lastName,
    image_url: 'https://img.clerk.com/example',
    has_image: false,
    primary_email_address_id: email === null ? null : 'idn_email_1',
    primary_phone_number_id: phone === null ? null : 'idn_phone_1',
    email_addresses:
      email === null
        ? []
        : [{ object: 'email_address', id: 'idn_email_1', email_address: email, verification: verification(emailVerified), linked_to: [] }],
    phone_numbers:
      phone === null
        ? []
        : [
            {
              object: 'phone_number',
              id: 'idn_phone_1',
              phone_number: phone,
              reserved_for_second_factor: false,
              default_second_factor: false,
              reserved: false,
              verification: verification(true),
              linked_to: [],
              backup_codes: [],
            },
          ],
    created_at: Date.parse('2026-11-01T09:00:00.000Z'),
    updated_at: updatedAt,
  } as unknown as ClerkUserJSON;
}
