/**
 * UNSAFE REFERENCE IMPLEMENTATION — not production code. See the header
 * comment in `src/unsafe-reference/index.ts` for the full warning; the
 * short version: `createInMemoryAuthProvider` stores plaintext passwords
 * and issues predictable, non-cryptographic session tokens. It exists only
 * to prove `AuthProvider` (defined in `../auth.ts`) is implementable and
 * unit-testable. Never wire this into anything that handles real
 * credentials.
 *
 * A real adapter (Supabase Auth, Auth0, a JWT-backed service) implements
 * the same `AuthProvider` interface without importing this file.
 */
import type { AuthCredentials, AuthProvider, AuthSession, AuthUser } from '../auth.js';

export interface InMemoryAuthProviderOptions {
  /** Session lifetime in ms. Defaults to 1 hour. */
  readonly sessionTtlMs?: number;
  /** Injectable clock for deterministic tests; defaults to `Date.now`. */
  readonly now?: () => number;
}

const DEFAULT_SESSION_TTL_MS = 60 * 60 * 1000;

interface StoredUser extends AuthUser {
  readonly password: string;
}

function createMemorySignUp(usersByEmail: Map<string, StoredUser>, now: () => number, allocateId: () => number): Pick<AuthProvider, 'signUp'> {
  return {
    async signUp(credentials: AuthCredentials): Promise<AuthUser> {
      if (usersByEmail.has(credentials.email)) {
        throw new Error(`email already registered: ${credentials.email}`);
      }
      const id = allocateId();
      const user: StoredUser = {
        id: `user-${id}`,
        email: credentials.email,
        password: credentials.password,
        createdAt: now(),
      };
      usersByEmail.set(credentials.email, user);
      return { id: user.id, email: user.email, createdAt: user.createdAt };
    },

  };
}

/** Creates the in-memory reference `AuthProvider`. No persistence — state is lost on process exit. */
export function createInMemoryAuthProvider(_required: Record<string, never>, options: InMemoryAuthProviderOptions = {}): AuthProvider {
  const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const now = options.now ?? Date.now;
  const usersByEmail = new Map<string, StoredUser>();
  const sessions = new Map<string, AuthSession>();
  let nextId = 1;
  let nextToken = 1;
  let nextExpiry = Infinity;

  function sweepSessions(nowMs: number): void {
    if (nowMs < nextExpiry) return;
    nextExpiry = Infinity;
    for (const [token, session] of sessions) {
      if (session.expiresAt <= nowMs) sessions.delete(token);
      else nextExpiry = Math.min(nextExpiry, session.expiresAt);
    }
  }

  return {
    ...createMemorySignUp(usersByEmail, now, () => { const id = nextId; nextId += 1; return id; }),

    async signIn(credentials: AuthCredentials): Promise<AuthSession> {
      const user = usersByEmail.get(credentials.email);
      if (!user || user.password !== credentials.password) {
        throw new Error('invalid email or password');
      }
      const nowMs = now();
      sweepSessions(nowMs);
      const tokenNumber = nextToken;
      nextToken += 1;
      const session: AuthSession = {
        token: `session-${tokenNumber}`,
        userId: user.id,
        expiresAt: nowMs + sessionTtlMs,
      };
      sessions.set(session.token, session);
      nextExpiry = Math.min(nextExpiry, session.expiresAt);
      return session;
    },

    async signOut({ token }: { token: string }): Promise<void> {
      sessions.delete(token);
    },

    async verifySession({ token }: { token: string }): Promise<AuthUser | null> {
      sweepSessions(now());
      const session = sessions.get(token);
      if (!session) return null;
      // This port surface has no deleteUser, so a session's userId always
      // resolves — the non-null assertion documents that invariant rather
      // than a defensive branch with no real runtime path.
      const user = [...usersByEmail.values()].find((u) => u.id === session.userId)!;
      return { id: user.id, email: user.email, createdAt: user.createdAt };
    },
  };
}
