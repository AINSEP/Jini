import { randomUUID } from 'node:crypto';
import { createCredentialCodec } from '../credential-codec.js';
import { createNodeCredentialCrypto } from '../run-credentials.js';
import type { OwnerSurface } from '../window-exchange-delivery.js';

export interface WindowOwnerSession {
  readonly ownerId: string;
  /** Stable per authenticated login session. Rotate on a new login. */
  readonly sessionId: string;
}

type WindowRequest<Request> = {
  request: Request;
  windowToken: unknown;
  /** Optional window claim for transports that already include one. */
  windowId?: unknown;
};

type SessionResolver<Request> = (request: Request) =>
  WindowOwnerSession | null | Promise<WindowOwnerSession | null>;

/**
 * Issue a bearer to each new window. Call resolve for every exchange request and
 * pass the result to window delivery. Keep credentials out of URLs and logs.
 * Create one binding per host process and use the same instance for registration
 * and verification. The delivery host still checks live window/app membership.
 */
export function createWindowExchangeBinding<Request>(
  { resolveSameOriginOwnerSession }: {
    /** Authenticate the owner session and enforce the host's same-origin policy. */
    resolveSameOriginOwnerSession: SessionResolver<Request>;
  },
  { now = Date.now, lifetimeMs = 30 * 60_000 }: { now?: () => number; lifetimeMs?: number } = {},
) {
  // Refuse a configuration that could issue non-expiring or immediately expired credentials.
  if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs <= 0) throw new RangeError('Invalid window credential lifetime');
  const { mint, read } = createCredentialCodec({ now });
  const { digest } = createNodeCredentialCrypto({});

  const changes = new Map<string, { surface: OwnerSurface; expiresAt: number }>();
  const listeners = new Set<(surface: OwnerSurface) => void>();

  function currentSurface(surface: OwnerSurface): OwnerSurface {
    const changed = changes.get(surface.windowId)?.surface;
    return changed?.ownerId === surface.ownerId ? { ...changed } : surface;
  }

  async function authenticate({ request, windowToken, windowId }: WindowRequest<Request>) {
    // Request fields are untrusted and only the signed claims can supply identity.
    if (typeof windowToken !== 'string') return null;
    const session = await resolveSameOriginOwnerSession(request);
    // Check the live owner session before reading the credential against the current clock.
    if (!session) return null;
    const claims = read(windowToken);
    // Tokens from another owner or a previous login cannot authenticate this request.
    if (claims?.ownerId !== session.ownerId || claims.sessionDigest !== digest({ token: session.sessionId })) return null;
    const verifiedWindowId = claims.windowId;
    // A window claim can constrain the verified result, but cannot override it.
    if (typeof verifiedWindowId !== 'string' || (windowId !== undefined && windowId !== verifiedWindowId)) return null;
    const scope = typeof claims.appId === 'string' ? { appId: claims.appId } : {};
    return { surface: { ownerId: session.ownerId, windowId: verifiedWindowId, ...scope }, expiresAt: claims.expires as number };
  }

  return {
    currentSurface,
    onRebind(listener: (surface: OwnerSurface) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** The app ID comes from the host's authorized app selection. Omit it to return to window-only scope. */
    async rebind({ appId, ...request }: WindowRequest<Request> & { appId?: string }): Promise<OwnerSurface | null> {
      const verified = await authenticate(request);
      if (!verified) return null;
      const { ownerId, windowId } = verified.surface;
      const surface = { ownerId, windowId, ...(appId === undefined ? {} : { appId }) };
      // Keep overrides only for the lifetime of their original bearer.
      for (const [id, change] of changes) if (change.expiresAt <= now()) changes.delete(id);
      changes.set(windowId, { surface, expiresAt: verified.expiresAt });
      for (const listener of [...listeners]) listener({ ...surface });
      return { ...surface };
    },
    /** The optional app ID comes from the host's authorized app selection. */
    async register({ request, appId }: { request: Request; appId?: string }): Promise<{
      surface: OwnerSurface; windowToken: string; expiresAt: number;
    } | null> {
      const session = await resolveSameOriginOwnerSession(request);
      // Registration is available only to authenticated same-origin owner sessions.
      if (!session) return null;
      const scope = appId === undefined ? {} : { appId };
      const surface: OwnerSurface = { ownerId: session.ownerId, windowId: randomUUID(), ...scope };
      const expiresAt = now() + lifetimeMs;
      const windowToken = mint({ ...surface, sessionDigest: digest({ token: session.sessionId }), expires: expiresAt });
      // Enforce the existing codec's size/expiry limits before returning an unusable credential.
      return read(windowToken) ? { surface, windowToken, expiresAt } : null;
    },

    /** Read the bearer from the request's private credential header. */
    async resolve(request: WindowRequest<Request>): Promise<OwnerSurface | null> {
      const verified = await authenticate(request);
      return verified ? currentSurface(verified.surface) : null;
    },
  };
}
