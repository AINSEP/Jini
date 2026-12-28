/**
 * Who may answer an approval card in the playground. The daemon prints a sign-in link to its own
 * console at boot; opening it gives that browser a session cookie. An agent's shell can reach the
 * daemon over loopback too, but it never sees the link, so it cannot answer its own card.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';

export const PLAYGROUND_OWNER = { id: 'playground-owner' } as const;
export const PLAYGROUND_SIGN_IN_PATH = '/api/playground/sign-in';
const COOKIE = 'jini_playground_session';

function matches(given: string, expected: string): boolean {
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createPlaygroundSignIn({ token = randomBytes(32).toString('base64url') }: { token?: string } = {}) {
  return {
    path: `${PLAYGROUND_SIGN_IN_PATH}?token=${token}`,
    /** The `Set-Cookie` value for the link's token, or `undefined` when the token is wrong. */
    cookieFor(given: unknown): string | undefined {
      return typeof given === 'string' && matches(given, token) ? `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/` : undefined;
    },
    resolvePerson({ headers }: { headers: { get(name: string): string | null } }): typeof PLAYGROUND_OWNER | undefined {
      const session = (headers.get('cookie') ?? '').split(';').map(part => part.trim()).find(part => part.startsWith(`${COOKIE}=`));
      return session !== undefined && matches(session.slice(COOKIE.length + 1), token) ? PLAYGROUND_OWNER : undefined;
    },
  };
}
