/**
 * Swappable identity/session port. See index.ts for capability-provider ownership and adoption scope.
 *
 * This file defines the port's stable interface/type surface and nothing else —
 * it has no imports at all, so a consumer implementing `AuthProvider`
 * themselves installs nothing. The non-production `createInMemoryAuthProvider` reference lives
 * behind `@jini-ai/capability-providers/unsafe-reference`. The unused concrete adapter
 * was retired; see development/cut-log/w2-042.md.
 */

export interface AuthCredentials {
  readonly email: string;
  readonly password: string;
}

export interface AuthUser {
  readonly id: string;
  readonly email: string;
  readonly createdAt: number;
}

export interface AuthSession {
  readonly token: string;
  readonly userId: string;
  readonly expiresAt: number;
}

export interface AuthProvider {
  /** Creates a new user. Rejects if `credentials.email` is already registered. */
  signUp(credentials: AuthCredentials): Promise<AuthUser>;
  /** Exchanges valid credentials for a new session. Rejects on an unknown email or wrong password. */
  signIn(credentials: AuthCredentials): Promise<AuthSession>;
  /** Invalidates a session token. A no-op on an already-invalid/unknown token. */
  signOut(required: { token: string }): Promise<void>;
  /** Resolves a session token to its user, or `null` if the token is unknown, invalidated, or expired. */
  verifySession(required: { token: string }): Promise<AuthUser | null>;
}
