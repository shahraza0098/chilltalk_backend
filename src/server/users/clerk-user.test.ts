import { describe, expect, it } from 'vitest';
import { displayNameFromClerk, snapshotFromClerkUser, splitDisplayName } from './clerk-user';
import { clerkUser } from './testing/fixtures';

describe('snapshotFromClerkUser', () => {
  it('maps the Clerk id, display name, verified primary email and Clerk updated_at', () => {
    const snapshot = snapshotFromClerkUser(clerkUser({ email: '  Asha@Example.COM ', phone: '+919876543210' }));
    expect(snapshot).toEqual({
      clerkUserId: 'user_clerk_1',
      name: 'Asha Rao',
      email: 'asha@example.com',
      phone: '+919876543210',
      clerkUpdatedAt: new Date('2026-11-01T10:00:00.000Z'),
    });
  });

  it('does not trust an unverified primary email', () => {
    expect(snapshotFromClerkUser(clerkUser({ emailVerified: false })).email).toBeNull();
  });

  it('handles users without email or phone', () => {
    const snapshot = snapshotFromClerkUser(clerkUser({ email: null, phone: null }));
    expect(snapshot.email).toBeNull();
    expect(snapshot.phone).toBeNull();
  });

  it('rejects a payload without updated_at', () => {
    const user = { ...clerkUser(), updated_at: undefined } as unknown as ReturnType<typeof clerkUser>;
    expect(() => snapshotFromClerkUser(user)).toThrow(/updated_at/);
  });
});

describe('displayNameFromClerk', () => {
  it('falls back to username, then to a generic name', () => {
    expect(displayNameFromClerk({ first_name: null, last_name: null, username: 'asha_r' })).toBe('asha_r');
    expect(displayNameFromClerk({ first_name: null, last_name: null, username: null })).toBe('User');
  });

  it('strips control characters, collapses whitespace and caps the length', () => {
    expect(displayNameFromClerk({ first_name: ' Asha\u0000\t', last_name: '  Rao ', username: null })).toBe('Asha Rao');
    expect(displayNameFromClerk({ first_name: 'a'.repeat(300), last_name: null, username: null })).toHaveLength(100);
  });

  it('round-trips through splitDisplayName', () => {
    for (const name of ['Asha', 'Asha Rao', 'Mary Jane Watson']) {
      const { firstName, lastName } = splitDisplayName(name);
      expect(displayNameFromClerk({ first_name: firstName, last_name: lastName || null, username: null })).toBe(name);
    }
  });
});
