import { clerkClient } from '@clerk/nextjs/server';
import { isClerkAPIResponseError } from '@clerk/nextjs/errors';
import { splitDisplayName, type ClerkUserJSON } from './clerk-user';

/** Server-to-server access to Clerk's Backend API (authenticated with CLERK_SECRET_KEY). */
export interface ClerkUserGateway {
  /** Returns the user, or null if Clerk has no user with this id. */
  getUser(clerkUserId: string): Promise<ClerkUserJSON | null>;
  updateName(clerkUserId: string, name: string): Promise<ClerkUserJSON>;
}

/** Clerk refused the submitted value itself (HTTP 400/422); retrying the same input will not help. */
export class ClerkInputRejectedError extends Error {
  constructor() {
    super('Clerk rejected the submitted value');
    this.name = 'ClerkInputRejectedError';
  }
}

type ClerkClient = Awaited<ReturnType<typeof clerkClient>>;

function rawJson(user: { raw: ClerkUserJSON | null }): ClerkUserJSON {
  if (user.raw === null) throw new Error('Clerk response did not include the raw user payload');
  return user.raw;
}

/**
 * Builds a gateway over a Clerk Backend API client. The app uses Next's request-scoped
 * `clerkClient`; operator scripts pass a client from `createClerkClient`.
 */
export function createClerkUserGateway(getClient: () => Promise<ClerkClient> | ClerkClient): ClerkUserGateway {
  return {
    async getUser(clerkUserId) {
      const client = await getClient();
      try {
        return rawJson(await client.users.getUser(clerkUserId));
      } catch (error) {
        if (isClerkAPIResponseError(error) && error.status === 404) return null;
        throw error;
      }
    },
    async updateName(clerkUserId, name) {
      const client = await getClient();
      try {
        return rawJson(await client.users.updateUser(clerkUserId, splitDisplayName(name)));
      } catch (error) {
        if (isClerkAPIResponseError(error) && (error.status === 400 || error.status === 422)) {
          throw new ClerkInputRejectedError();
        }
        throw error;
      }
    },
  };
}

export const clerkUserGateway: ClerkUserGateway = createClerkUserGateway(clerkClient);
