/**
 * @module xai/routes
 * xAI OAuth sign-in/status/disconnect and Responses-API X search, with host-injected OAuth,
 * clock, URL guard and incident reporting. Wire shapes: packages/server/openapi/xai.yaml.
 * Provenance: OD apps/daemon/src/routes/xai.ts; 5bd5e6b3d^:packages/http/source-map.md, row 27.
 *
 * The PoC client id is registered with http://127.0.0.1:56121/callback, so its loopback
 * defaults stay fixed. Hosts may override them for their own registration or tests.
 * Mounted routes share one pending-auth cache and listener slot across the entire OAuth flow.
 * Direct handlers also resolve defaults; multi-call tests must supply shared state explicitly.
 *
 * Internal failures use the host's generic, correlation-bearing incident response. Search errors
 * are redacted of the bearer token before reporting; OAuth errors use the host's redaction policy.
 * Pre-network OAuth-state validation failures remain client-correctable BAD_REQUEST responses.
 * Search checks connected credentials; entitlement decisions belong to the upstream provider.
 */
import { redactSecrets } from '@jini-ai/core';
import { firstOptionalFieldError, type OptionalFieldCheck } from '@jini-ai/core/contracts/agents/proxy-provider-kit';
import type { BaseUrlGuardPort } from '@jini-ai/core/contracts/agents';
import { createApiError } from '@jini-ai/protocol';
import { defineJsonRoute, jsonRoute, validationError, err, ok, type JsonRouteSpec, type ReportRouteInternalError, type Result, type RouteHostContext, type RouteInputContext, type ServerRoute } from '@jini-ai/core/contracts/server';
import { trimCharsEnd } from '@jini-ai/core/text';
import type {
  OAuthCallbackListener, OAuthCallbackOutcome, OAuthPendingAuthorizations, OAuthPkceFlowPort, OAuthPkceProviderConfig, OAuthTokenResponse, StoredOAuthToken,
} from './oauth-port.js';
import { XAI_OAUTH_PROVIDER_CONFIG, XAI_OAUTH_REDIRECT_HOST, XAI_OAUTH_REDIRECT_PATH, XAI_OAUTH_REDIRECT_PORT } from './preset.js';

/** What a host hands the xAI route list: the same-origin policy and incident sink, the reporter, and the body ceiling.
 * A structural subset of the daemon's route host, so a daemon host passes its own object with no adapter. */
export interface XaiRouteHost {
  readonly context: RouteHostContext;
  readonly reportInternalError: ReportRouteInternalError;
  readonly jsonBodyMaxBytes: number;
}

/** Plain words per failing operation; the caller also gets the request ID. */
const XAI_FAILURE_MESSAGES: Readonly<Record<XaiErrorSource, string>> = {
  'oauth-start': 'xAI sign-in could not start. Try again; if it keeps failing, copy the request ID and report this problem.',
  'oauth-complete': 'xAI sign-in could not be completed. Try again; if it keeps failing, copy the request ID and report this problem.',
  'oauth-disconnect': 'xAI could not be disconnected. Try again; if it keeps failing, copy the request ID and report this problem.',
  'auth-status': 'The xAI connection status could not be read. Try again; if it keeps failing, copy the request ID and report this problem.',
  search: 'The X search could not be completed. Try again; if it keeps failing, copy the request ID and report this problem.',
};

const DEFAULT_TOKEN_FILE_NAME = 'xai-oauth-token.json';
/** Matches the loopback listener's own 30-minute self-close timeout (OD's real comment: keeps the
 * PKCE state, the open socket, and any paste-back UI expiring together). */
const DEFAULT_PENDING_AUTH_TTL_MS = 30 * 60 * 1000;
const DEFAULT_SEARCH_BASE_URL = 'https://api.x.ai/v1';
/** xAI's real Responses-API model id for `x_search`, per OD's origin `X_SEARCH_DEFAULT_MODEL`. */
const DEFAULT_SEARCH_MODEL = 'grok-4.20-reasoning';

/** Deadline for one xAI search request, covering the response body as well as the request. Matches `research.ts`'s `DEFAULT_TAVILY_TIMEOUT_MS` — the two outbound-provider paths in this package should not disagree about how long a stalled upstream may pin a handler. */
const DEFAULT_SEARCH_TIMEOUT_MS = 30_000;

type XaiErrorSource = 'oauth-start' | 'oauth-complete' | 'oauth-disconnect' | 'auth-status' | 'search';

export interface XaiHttpDeps {
  /** The OAuth+PKCE mechanics, bound by the host (agent-runtime's functions). Required: this plugin imports no implementation. */
  readonly oauth: OAuthPkceFlowPort;
  /** Refuses a search base URL that points at an internal address (SSRF guard). Required, host-bound. */
  readonly baseUrlGuard: BaseUrlGuardPort;
  /** The clock for token save/expiry instants. Required, host-bound. */
  readonly now: () => number;
  /** Directory the xAI OAuth token is persisted under (`<dataDir>/<tokenFileName>`). Defaults to `process.cwd()` — a host with a real dataDir should override this (matching `create-local-node-daemon.ts`'s `memoryRoutesDeps.dataDir` pattern). */
  readonly dataDir?: string;
  /** On-disk file name for the stored token, scoped under `dataDir`. Defaults to `xai-oauth-token.json`. */
  readonly tokenFileName?: string;
  /** The OAuth+PKCE provider config to drive the dance against. Defaults to `@jini-ai/agent-runtime`'s real `XAI_OAUTH_PROVIDER_CONFIG` preset — override only to point at a different client_id/issuer (e.g. once a non-PoC xAI client_id is provisioned). */
  readonly providerConfig?: OAuthPkceProviderConfig;
  /** Loopback callback host `providerConfig.clientId` is registered against. Defaults to `XAI_OAUTH_REDIRECT_HOST` (`127.0.0.1`) — see module doc on why this is fixed for xAI's PoC client_id. */
  readonly callbackHost?: string;
  /** Loopback callback port `providerConfig.clientId` is registered against. Defaults to `XAI_OAUTH_REDIRECT_PORT` (`56121`). */
  readonly callbackPort?: number;
  /** Loopback callback path `providerConfig.clientId` is registered against. Defaults to `XAI_OAUTH_REDIRECT_PATH` (`/callback`). */
  readonly callbackPath?: string;
  /** In-memory pending-authorization cache backing the begin/complete dance. Defaults to a fresh 30-minute `PendingAuthCache`, shared across every request `xaiRoutes` mounts — see module doc on why this must be resolved once, not per-call. */
  readonly pending?: OAuthPendingAuthorizations;
  /** Mutable slot holding the in-flight loopback listener, if any (only one OAuth dance can be in flight at a time — the port is a singleton). Shared the same way `pending` is. Defaults to `{ current: null }`. */
  readonly listenerRef?: { current: OAuthCallbackListener | null };
  /** Base URL for xAI's Responses API (`POST {searchBaseUrl}/responses`). Defaults to `https://api.x.ai/v1`. */
  readonly searchBaseUrl?: string;
  /** Model id sent to the Responses API when a search request doesn't supply its own. Defaults to xAI's real `grok-4.20-reasoning`. */
  readonly searchDefaultModel?: string;
  readonly fetchImpl?: typeof fetch;
  /** Deadline for one search request *and* its response body, in milliseconds. Defaults to {@link DEFAULT_SEARCH_TIMEOUT_MS}. */
  readonly searchTimeoutMs?: number;
  /** Required for direct handlers; {@link xaiRoutes} binds the host's reporter. */ readonly reportInternalError: ReportRouteInternalError;
}

interface ResolvedXaiHttpDeps {
  dataDir: string;
  tokenFileName: string;
  providerConfig: OAuthPkceProviderConfig;
  callbackHost: string;
  callbackPort: number;
  callbackPath: string;
  pending: OAuthPendingAuthorizations;
  listenerRef: { current: OAuthCallbackListener | null };
  oauth: OAuthPkceFlowPort;
  baseUrlGuard: BaseUrlGuardPort;
  now: () => number;
  searchBaseUrl: string;
  searchDefaultModel: string;
  fetchImpl: typeof fetch;
  searchTimeoutMs: number;
  reportInternalError: ReportRouteInternalError;
}

/** The one incident owner for every xAI route failure (local wrapper: it picks the message). */
function reportXaiInternalError(
  { resolved, source, error }: { readonly resolved: Pick<ResolvedXaiHttpDeps, 'reportInternalError'>; readonly source: XaiErrorSource; readonly error: unknown },
  _optional: Record<string, never> = {},
): ReturnType<typeof createApiError> {
  return resolved.reportInternalError({ report: { source, error }, logSource: `xai/${source}`, message: XAI_FAILURE_MESSAGES[source] });
}

/** Resolves every optional `XaiHttpDeps` field to a concrete value. Idempotent — calling this again on an already-resolved object (e.g. `xaiRoutes`'s own single resolution, passed through to each route's `handle`) is a harmless pass-through. See module doc on why stateful fields (`pending`/`listenerRef`) must be resolved once per registration, not once per request. */
function resolveXaiHttpDeps(deps: XaiHttpDeps): ResolvedXaiHttpDeps {
  return { ...resolveOAuthFlowDeps(deps), ...resolveStorageAndSearchDeps(deps) };
}

/** The OAuth dance's provider, loopback-callback and in-flight state defaults. */
function resolveOAuthFlowDeps(deps: XaiHttpDeps): Pick<ResolvedXaiHttpDeps, 'providerConfig' | 'callbackHost' | 'callbackPort' | 'callbackPath' | 'pending' | 'listenerRef' | 'oauth' | 'baseUrlGuard' | 'now'> {
  return {
    providerConfig: deps.providerConfig ?? XAI_OAUTH_PROVIDER_CONFIG,
    callbackHost: deps.callbackHost ?? XAI_OAUTH_REDIRECT_HOST,
    callbackPort: deps.callbackPort ?? XAI_OAUTH_REDIRECT_PORT,
    callbackPath: deps.callbackPath ?? XAI_OAUTH_REDIRECT_PATH,
    pending: deps.pending ?? deps.oauth.createPendingCache({}, { ttlMs: DEFAULT_PENDING_AUTH_TTL_MS }),
    listenerRef: deps.listenerRef ?? { current: null },
    oauth: deps.oauth,
    baseUrlGuard: deps.baseUrlGuard,
    now: deps.now,
  };
}

/** Token storage, search transport and error-sink defaults. */
function resolveStorageAndSearchDeps(deps: XaiHttpDeps): Pick<ResolvedXaiHttpDeps, 'dataDir' | 'tokenFileName' | 'searchBaseUrl' | 'searchDefaultModel' | 'fetchImpl' | 'searchTimeoutMs' | 'reportInternalError'> {
  return {
    dataDir: deps.dataDir ?? process.cwd(),
    tokenFileName: deps.tokenFileName ?? DEFAULT_TOKEN_FILE_NAME,
    searchBaseUrl: deps.searchBaseUrl ?? DEFAULT_SEARCH_BASE_URL,
    searchDefaultModel: deps.searchDefaultModel ?? DEFAULT_SEARCH_MODEL,
    fetchImpl: deps.fetchImpl ?? fetch,
    searchTimeoutMs: deps.searchTimeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS,
    reportInternalError: deps.reportInternalError,
  };
}

function xaiRedirectUri(resolved: ResolvedXaiHttpDeps): string {
  return `http://${resolved.callbackHost}:${resolved.callbackPort}${resolved.callbackPath}`;
}

/** Tracks only the state's lookup key; `PendingAuthCache` remains the single-use authorization owner.
 * Keying by the shared listener slot keeps cancellation scoped to one mounted route pack. */
const pendingOAuthStates = new WeakMap<object, string>();

/** Revokes the pending state before stopping and clearing its listener. Listener shutdown is
 * best-effort — the listener self-closes on completion/timeout anyway, matching OD's origin
 * `stopActiveListener`. Revocation must precede the await so a late paste-back cannot reconnect. */
async function stopListener({ listenerRef, pending }: Pick<ResolvedXaiHttpDeps, 'listenerRef' | 'pending'>, _optional: Record<string, never> = {}): Promise<void> {
  const state = pendingOAuthStates.get(listenerRef);
  pendingOAuthStates.delete(listenerRef);
  if (state !== undefined) pending.consume({ state });
  const current = listenerRef.current;
  listenerRef.current = null;
  if (!current) return;
  try {
    await current.stop();
  } catch {
    // Best-effort only — see this function's own doc.
  }
}

/**
 * Serializes OAuth starts that share one `listenerRef`, keyed by the ref object itself (a
 * `WeakMap`, so a host that discards a registration's deps does not leak an entry here).
 *
 * The loopback callback port is a singleton, and `oauth/start` both checks and claims it
 * (`listenerRef.current`) across two `await`s (`beginOAuthPkce` then `startCallbackListener`).
 * Without serializing, two concurrent starts could both observe `listenerRef.current === null`
 * before either claimed it, both proceed to open a listener, and the second's write would
 * silently clobber the first's — the first caller would already have been handed an
 * `authorizeUrl` whose callback endpoint just died, with no error ever surfaced to it. That is
 * the exact race `xaiOauthStartRoute`'s own `OAUTH_FLOW_IN_PROGRESS` conflict check exists to
 * reject instead of silently losing. Serializing makes "check the slot, then claim it" the single
 * indivisible step it always needed to be, so that check can never race with itself.
 */
const oauthStartQueues = new WeakMap<object, Promise<unknown>>();

function serializeOauthStart<T>(key: object, task: () => Promise<T>): Promise<T> {
  const previous = oauthStartQueues.get(key) ?? Promise.resolve();
  // `then(task, task)` so a rejected predecessor still lets the next start run — this is a mutex,
  // not a dependency chain.
  const next = previous.then(task, task);
  // The stored link must never reject, or an unhandled rejection escapes and every later start
  // inherits it. Only the returned promise carries the outcome.
  oauthStartQueues.set(key, next.then(() => undefined, () => undefined));
  return next;
}

/**
 * Maps a token-endpoint response onto the persisted record. Pure (the save instant is a parameter)
 * so the mapping is testable on its own. `token_type` is optional on the wire type; today's
 * exchange path always supplies it (openid-client rejects a response without one), and an absent
 * value is stored as RFC 6750's `Bearer`. Exported for this module's tests; not re-exported.
 */
export function toStoredOAuthToken({ tokenResp, nowMs }: { tokenResp: OAuthTokenResponse; nowMs: number }): StoredOAuthToken {
  const stored: StoredOAuthToken = {
    accessToken: tokenResp.access_token,
    tokenType: tokenResp.token_type ?? 'Bearer',
    savedAt: nowMs,
  };
  if (tokenResp.refresh_token) stored.refreshToken = tokenResp.refresh_token;
  if (tokenResp.scope) stored.scope = tokenResp.scope;
  if (typeof tokenResp.expires_in === 'number') {
    stored.expiresAt = nowMs + tokenResp.expires_in * 1000;
  }
  return stored;
}

/** Both completion paths consume the OAuth state before saving with the host's clock. */
async function completeAndPersistToken({ resolved, state, code }: { resolved: ResolvedXaiHttpDeps; state: string; code: string }): Promise<void> {
  const tokenResp = await resolved.oauth.complete({ config: resolved.providerConfig, pending: resolved.pending, state, code }, { fetchImpl: resolved.fetchImpl });
  const stored = toStoredOAuthToken({ tokenResp, nowMs: resolved.now() });
  await resolved.oauth.tokens.set({ dataDir: resolved.dataDir, fileName: resolved.tokenFileName, token: stored });
}

/** Invoked when the loopback listener actually receives xAI's redirect (the real-browser path, as opposed to `oauth/complete`'s manual paste-back path — xAI's own docs note the loopback redirect commonly shows the user a code to paste rather than following the redirect). No HTTP response to write here; failures are only reported through the internal-error sink. */
async function handleListenerCallback(resolved: ResolvedXaiHttpDeps, outcome: OAuthCallbackOutcome): Promise<void> {
  resolved.listenerRef.current = null;
  if (outcome.kind !== 'ok') {
    reportXaiInternalError({ resolved, source: 'oauth-start', error: new Error(`xAI OAuth callback failed: ${outcome.error}`) });
    return;
  }
  try {
    await completeAndPersistToken({ resolved, state: outcome.state, code: outcome.code });
  } catch (error) {
    reportXaiInternalError({ resolved, source: 'oauth-start', error });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Trims before checking/returning — matches OD's real route handlers, which trim `state`/`code`
 * (`routes/xai.ts:154-157`) and `query` (`routes/xai.ts:258`) before ever using them, so a
 * paste-back value with incidental leading/trailing whitespace (the common case for xAI's own
 * loopback-redirect UX, which shows the user a code to copy rather than following a redirect — see
 * this file's own `xaiOauthCompleteRoute` doc) still matches the exact state string the pending-auth
 * cache stored it under. Live-verified against the real OD daemon (2026-07-22 live-parity pass):
 * `POST /oauth/complete` with a state padded in extra spaces around a real, still-pending state
 * proceeded straight to the token exchange (reaching `auth.x.ai`'s real "invalid_grant" response)
 * instead of failing with "state not found or expired" — proving OD's server-side trim, not just its
 * request-body parsing, is load-bearing. This file's own three `nonEmptyString` call sites
 * (`state`/`code` in `parseXaiOauthComplete`, `query` in `parseXaiSearch`) are exactly OD's three
 * trimmed fields — `fromDate`/`toDate`/`model` deliberately remain untrimmed, matching OD's own untrimmed `from_date`/`to_date`/`model` handling. */
function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

// ---------------------------------------------------------------------------
// POST /api/xai/oauth/start
// ---------------------------------------------------------------------------

interface XaiOauthStartResponse {
  readonly authorizeUrl: string;
  readonly state: string;
  readonly callback: { readonly host: string; readonly port: number };
}

export const xaiOauthStartRoute = defineJsonRoute<void, XaiOauthStartResponse, XaiHttpDeps>({
  method: 'post', path: '/api/xai/oauth/start', parse: () => ok({ value: undefined }), handle: async ({ input: _input, deps }) => {
    const resolved = resolveXaiHttpDeps(deps);
    // Only one OAuth dance can be in flight at a time — the loopback port is a singleton. A
    // second `start` arriving while a listener from a prior `start` is still bound/waiting used
    // to silently stop that listener and open a new one: the first caller's already-returned
    // `authorizeUrl` would point at a now-dead callback endpoint with no error ever surfaced to
    // it. Fail loud instead: reject with a conflict and require the caller to finish
    // (`oauth/complete`) or explicitly cancel (`POST /api/xai/oauth/cancel`) the in-flight flow
    // first. The check-then-claim runs under `serializeOauthStart` so two concurrent starts can't
    // both observe an empty slot — see that function's doc.
    return serializeOauthStart(resolved.listenerRef, async () => {
      if (resolved.listenerRef.current !== null) {
        return err({
          error: createApiError({ code: 'OAUTH_FLOW_IN_PROGRESS', message: 'an xAI OAuth flow is already in progress — complete it, or cancel it via POST /api/xai/oauth/cancel, before starting a new one' }, )
        });
      }
      try {
        const { authorizeUrl, state } = resolved.oauth.begin({
          config: resolved.providerConfig,
          pending: resolved.pending,
          redirectUri: xaiRedirectUri(resolved),
        });
        pendingOAuthStates.set(resolved.listenerRef, state);
        const listener = await resolved.oauth.startCallbackListener({
          host: resolved.callbackHost,
          port: resolved.callbackPort,
          path: resolved.callbackPath,
          expectedState: state,
          onCallback: (outcome) => handleListenerCallback(resolved, outcome),
        });
        resolved.listenerRef.current = listener;
        return ok({
          value: {
            authorizeUrl,
            state,
            callback: { host: listener.address.host, port: listener.address.port },
          }
        });
      } catch (error) {
        await stopListener(resolved);
        return err({ error: reportXaiInternalError({ resolved, source: 'oauth-start', error }) });
      }
    });
  }
}, { requireSameOrigin: true });

// ---------------------------------------------------------------------------
// POST /api/xai/oauth/complete
// ---------------------------------------------------------------------------

interface XaiOkResponse {
  readonly ok: true;
}

interface XaiOauthCompleteRequest {
  readonly state: string;
  readonly code: string;
}

function parseXaiOauthComplete(input: RouteInputContext): Result<XaiOauthCompleteRequest> {
  if (!isRecord(input.body)) return err({ error: validationError({ message: 'body must be a JSON object' }) });
  const state = nonEmptyString(input.body.state);
  if (!state) return err({ error: validationError({ message: 'state must be a non-empty string' }, { issues: [{ path: 'state', message: 'required non-empty string' }] }) });
  const code = nonEmptyString(input.body.code);
  if (!code) return err({ error: validationError({ message: 'code must be a non-empty string' }, { issues: [{ path: 'code', message: 'required non-empty string' }] }) });
  return ok({ value: { state, code } });
}

export const xaiOauthCompleteRoute = defineJsonRoute<XaiOauthCompleteRequest, XaiOkResponse, XaiHttpDeps>({
  method: 'post', path: '/api/xai/oauth/complete', parse: parseXaiOauthComplete, handle: async ({ input: { state, code }, deps }) => {
    const resolved = resolveXaiHttpDeps(deps);
    try {
      await completeAndPersistToken({ resolved, state, code });
      // We won the race against the loopback listener (or it was never going to resolve in the
      // first place); shut it down so the next `oauth/start` has a clean slate — matching OD's
      // origin behavior on a successful manual paste-back.
      await stopListener(resolved);
      return ok({ value: { ok: true } });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // `completeOAuthPkce`'s own pre-network validation errors ("state not found or expired",
      // "state mismatch...") carry no secret and are a legitimate client-correctable failure —
      // surfaced verbatim as BAD_REQUEST rather than folded into the SEC-005 INTERNAL_ERROR path
      // below. Exact-prefix match, not substring:
      // pkce.ts#tokenRequest's upstream-error message ("token endpoint rejected request: ...")
      // can legitimately contain the substring "OAuth state" inside an attacker-influenced token
      // endpoint error body, which must never be reflected raw to the caller.
      if (message.startsWith(`${resolved.providerConfig.providerId} OAuth state`)) {
        return err({ error: validationError({ message }) });
      }
      return err({ error: reportXaiInternalError({ resolved, source: 'oauth-complete', error }) });
    }
  }
}, { requireSameOrigin: true });

// ---------------------------------------------------------------------------
// POST /api/xai/oauth/cancel
// ---------------------------------------------------------------------------

export const xaiOauthCancelRoute = defineJsonRoute<void, XaiOkResponse, XaiHttpDeps>({
  method: 'post', path: '/api/xai/oauth/cancel', parse: () => ok({ value: undefined }), handle: async ({ input: _input, deps }) => {
    const resolved = resolveXaiHttpDeps(deps);
    // Cancel revokes the pending state and stops the listener; it must never wipe a stored
    // token — a user clicking Cancel mid-reconnect would otherwise lose their existing grant. Disconnect
    // (below) is the destructive path. Preserves OD's origin `oauth/cancel` token-retention behavior.
    await stopListener(resolved);
    return ok({ value: { ok: true } });
  }
}, { requireSameOrigin: true });

// ---------------------------------------------------------------------------
// GET /api/xai/auth/status
// ---------------------------------------------------------------------------

interface XaiAuthStatusResponse {
  readonly connected: boolean;
  readonly expiresAt: number | null;
  readonly scope: string | null;
  readonly savedAt: number | null;
  readonly listening: boolean;
}

export const xaiAuthStatusRoute = defineJsonRoute<void, XaiAuthStatusResponse, XaiHttpDeps>({
  method: 'get', path: '/api/xai/auth/status', parse: () => ok({ value: undefined }), handle: async ({ input: _input, deps }) => {
    const resolved = resolveXaiHttpDeps(deps);
    try {
      const token = await resolved.oauth.tokens.get({ dataDir: resolved.dataDir, fileName: resolved.tokenFileName });
      const listening = resolved.listenerRef.current !== null;
      if (!token) return ok({ value: { connected: false, expiresAt: null, scope: null, savedAt: null, listening } });
      return ok({
        value: {
          connected: true,
          expiresAt: token.expiresAt ?? null,
          scope: token.scope ?? null,
          savedAt: token.savedAt,
          listening,
        }
      });
    } catch (error) {
      return err({ error: reportXaiInternalError({ resolved, source: 'auth-status', error }) });
    }
  }
}, { requireSameOrigin: true });

// ---------------------------------------------------------------------------
// POST /api/xai/oauth/disconnect
// ---------------------------------------------------------------------------

export const xaiOauthDisconnectRoute = defineJsonRoute<void, XaiOkResponse, XaiHttpDeps>({
  method: 'post', path: '/api/xai/oauth/disconnect', parse: () => ok({ value: undefined }), handle: async ({ input: _input, deps }) => {
    const resolved = resolveXaiHttpDeps(deps);
    try {
      await stopListener(resolved);
      await resolved.oauth.tokens.clear({ dataDir: resolved.dataDir, fileName: resolved.tokenFileName });
      return ok({ value: { ok: true } });
    } catch (error) {
      return err({ error: reportXaiInternalError({ resolved, source: 'oauth-disconnect', error }) });
    }
  }
}, { requireSameOrigin: true });

// ---------------------------------------------------------------------------
// POST /api/xai/search
// ---------------------------------------------------------------------------

interface XaiSearchRequest {
  readonly query: string;
  readonly allowedXHandles?: readonly string[];
  readonly excludedXHandles?: readonly string[];
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly enableImageUnderstanding?: boolean;
  readonly enableVideoUnderstanding?: boolean;
  readonly model?: string;
}

function parseXaiSearch(input: RouteInputContext): Result<XaiSearchRequest> {
  if (!isRecord(input.body)) return err({ error: validationError({ message: 'body must be a JSON object' }) });
  const body = input.body;
  const query = nonEmptyString(body.query);
  if (!query) return err({ error: validationError({ message: 'query must be a non-empty string' }, { issues: [{ path: 'query', message: 'required non-empty string' }] }) });

  const error = firstOptionalFieldError({ record: body, checks: XAI_SEARCH_OPTIONAL_FIELDS });
  if (error) return err({ error });
  const fields: Record<string, unknown> = {};
  for (const [key] of XAI_SEARCH_OPTIONAL_FIELDS) {
    if (isProvidedSearchValue(body[key])) fields[key] = body[key];
  }
  return ok({ value: { query, ...fields } });
}

/** Table order is the validation order: the first failing field is the one a caller sees. */
const XAI_SEARCH_OPTIONAL_FIELDS: readonly OptionalFieldCheck[] = [
  ['allowedXHandles', (value) => Array.isArray(value) && value.every((v) => typeof v === 'string'), 'allowedXHandles must be an array of strings when provided'],
  ['excludedXHandles', (value) => Array.isArray(value) && value.every((v) => typeof v === 'string'), 'excludedXHandles must be an array of strings when provided'],
  ['fromDate', (value) => typeof value === 'string', 'fromDate must be a string when provided'],
  ['toDate', (value) => typeof value === 'string', 'toDate must be a string when provided'],
  ['enableImageUnderstanding', (value) => typeof value === 'boolean', 'enableImageUnderstanding must be a boolean when provided'],
  ['enableVideoUnderstanding', (value) => typeof value === 'boolean', 'enableVideoUnderstanding must be a boolean when provided'],
  ['model', (value) => typeof value === 'string', 'model must be a string when provided'],
];

/** An empty string or empty handle list counts as not provided (dropped from the request); `false` is kept. */
function isProvidedSearchValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return value !== undefined && value !== '';
}

interface XaiSearchResponse {
  readonly answer: string;
  readonly citations: readonly string[];
  readonly model: string;
}

/** Every well-formed `output[].content[]` block of a Responses-API payload, skipping malformed items and blocks. */
function outputContentBlocks(data: Record<string, unknown>): Record<string, unknown>[] {
  const output = data.output;
  if (!Array.isArray(output)) return [];
  return output.filter(isRecord).flatMap((item) => (Array.isArray(item.content) ? item.content.filter(isRecord) : []));
}

/** Pulls the assistant's main text out of an xAI Responses-API payload — the convenience `output_text` field, or the structured `output[].content[].text` form. Ported from OD's `extractAnswerText` (same behaviour; the walk is shared with `extractUrlCitations` via `outputContentBlocks`). */
function extractAnswerText(data: unknown): string {
  if (!isRecord(data)) return '';
  const direct = data.output_text;
  if (typeof direct === 'string' && direct.trim()) return direct;
  const chunks = outputContentBlocks(data)
    .map((block) => block.text)
    .filter((text): text is string => typeof text === 'string' && text.length > 0);
  return chunks.join('\n').trim();
}

/** The trimmed URL of one `url_citation` annotation, or `''` for anything else. */
function urlCitationOf(annotation: unknown): string {
  if (!isRecord(annotation) || annotation.type !== 'url_citation') return '';
  return typeof annotation.url === 'string' ? annotation.url.trim() : '';
}

/** Walks every annotation in the Responses-API output and returns the unique URL citations (`type: 'url_citation'`). Ported from OD's `extractUrlCitations` (same behaviour, first-seen order). */
function extractUrlCitations(data: unknown): string[] {
  if (!isRecord(data)) return [];
  const urls = outputContentBlocks(data)
    .flatMap((block) => (Array.isArray(block.annotations) ? block.annotations : []))
    .map(urlCitationOf)
    .filter((url) => url.length > 0);
  return [...new Set(urls)];
}

/** Builds the `x_search` native tool payload, translating only the provided fields to xAI's snake_case names. */
function buildXSearchTool(request: XaiSearchRequest): Record<string, unknown> {
  const xSearchTool: Record<string, unknown> = { type: 'x_search' };
  if (request.allowedXHandles?.length) xSearchTool.allowed_x_handles = request.allowedXHandles;
  if (request.excludedXHandles?.length) xSearchTool.excluded_x_handles = request.excludedXHandles;
  if (request.fromDate) xSearchTool.from_date = request.fromDate;
  if (request.toDate) xSearchTool.to_date = request.toDate;
  if (request.enableImageUnderstanding === true) xSearchTool.enable_image_understanding = true;
  if (request.enableVideoUnderstanding === true) xSearchTool.enable_video_understanding = true;
  return xSearchTool;
}

/** One search call's deadline signal plus the secret every thrown message must be redacted of. */
interface XaiCallGuard {
  readonly signal: AbortSignal;
  readonly timedOutMessage: string;
  readonly accessToken: string;
}

/** A thrown fetch/body-read failure as the timeout message when the deadline fired, else as a `prefix: message` with `accessToken` redacted. */
function xaiCallFailure(guard: XaiCallGuard, prefix: string, error: unknown): Error {
  if (guard.signal.aborted) return new Error(guard.timedOutMessage);
  const message = error instanceof Error ? error.message : String(error);
  return new Error(redactSecrets({ input: `${prefix}: ${message}` }, { exactSecrets: [guard.accessToken] }));
}

async function postXaiResponses({ fetchImpl, url, requestBody, guard }: {
  fetchImpl: typeof fetch;
  url: string;
  requestBody: Record<string, unknown>;
  guard: XaiCallGuard;
}): Promise<Response> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${guard.accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(requestBody),
      signal: guard.signal,
    });
  } catch (error) {
    throw xaiCallFailure(guard, 'xAI request failed', error);
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(redactSecrets({ input: `xAI ${response.status}: ${text.slice(0, 240) || 'no body'}` }, { exactSecrets: [guard.accessToken] }));
  }
  return response;
}

async function readXaiJson(response: Response, guard: XaiCallGuard): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    throw xaiCallFailure(guard, 'xAI response could not be read', error);
  }
}

/** Calls xAI's real `POST {searchBaseUrl}/responses` endpoint with the `x_search` native tool, using `accessToken` as the bearer credential. Throws (never a `Result`) on any failure — `xaiSearchRoute.handle` is the one place that converts a thrown error into this package's SEC-005 response shape. Any thrown message is pre-redacted of `accessToken` here so the sink never even logs it unredacted. */
async function callXaiSearch(resolved: ResolvedXaiHttpDeps, accessToken: string, request: XaiSearchRequest): Promise<XaiSearchResponse> {
  const baseUrlCheck = resolved.baseUrlGuard.validate({ baseUrl: resolved.searchBaseUrl });
  if (baseUrlCheck.error) throw new Error(baseUrlCheck.error);
  const base = trimCharsEnd({ text: resolved.searchBaseUrl, chars: '/' });
  const model = request.model ?? resolved.searchDefaultModel;

  const requestBody = {
    model,
    input: [{ role: 'user', content: request.query }],
    tools: [buildXSearchTool(request)],
    store: false,
  };

  // One deadline covering the request *and* the body read, mirroring `research.ts`'s Tavily call.
  // Arming it only around `fetch` would leave the far more common stall unbounded: an upstream that
  // returns headers promptly and then never finishes the body still pins this handler, its socket
  // and the caller's connection forever. The timer is cleared in a `finally` so a fast response
  // does not leave one armed.
  const timeoutController = new AbortController();
  const timeoutHandle = setTimeout(() => timeoutController.abort(), resolved.searchTimeoutMs);
  const guard: XaiCallGuard = {
    signal: timeoutController.signal,
    timedOutMessage: `xAI request timed out after ${resolved.searchTimeoutMs}ms`,
    accessToken,
  };
  try {
    const response = await postXaiResponses({ fetchImpl: resolved.fetchImpl, url: `${base}/responses`, requestBody, guard });
    const data = await readXaiJson(response, guard);
    return { answer: extractAnswerText(data), citations: extractUrlCitations(data), model };
  } finally {
    clearTimeout(timeoutHandle);
  }
}

export const xaiSearchRoute = defineJsonRoute<XaiSearchRequest, XaiSearchResponse, XaiHttpDeps>({
  method: 'post', path: '/api/xai/search', parse: parseXaiSearch, handle: async ({ input: request, deps }) => {
    const resolved = resolveXaiHttpDeps(deps);

    try {
      const credential = await resolved.oauth.resolveBearer({ config: resolved.providerConfig, tokenFileName: resolved.tokenFileName, dataDir: resolved.dataDir }, { fetchImpl: resolved.fetchImpl });
      if (!credential) {
        // Missing credentials are a normal 503; upstream owns entitlement decisions.
        return err({ error: createApiError({ code: 'NOT_CONFIGURED', message: 'no xAI account connected — sign in via /api/xai/oauth/start first' }) });
      }
      const result = await callXaiSearch(resolved, credential.accessToken, request);
      return ok({ value: result });
    } catch (error) {
      return err({ error: reportXaiInternalError({ resolved, source: 'search', error }) });
    }
  }
}, { requireSameOrigin: true });

/** `deps` with the host's reporter added, without copying `deps`: every member stays readable through the original object. */
function withHostReporter<Deps extends object>({ deps, host }: { readonly deps: Deps; readonly host: XaiRouteHost }, _optional: Record<string, never> = {}): Deps & { readonly reportInternalError: ReportRouteInternalError } {
  return Object.create(deps, { reportInternalError: { value: host.reportInternalError, enumerable: true } }) as Deps & { readonly reportInternalError: ReportRouteInternalError };
}

/** One JSON spec as a server route: the host's body limit bounds (never replaces) the spec's, and the host's reporter is applied. The same-origin check is the JSON route's own, driven by `requireSameOrigin`. */
function hostedJsonRoute<I, O>({ spec, deps, host }: { readonly spec: JsonRouteSpec<I, O, XaiHttpDeps>; readonly deps: XaiHttpDeps; readonly host: XaiRouteHost }, _optional: Record<string, never> = {}): ServerRoute {
  const maxBodyBytes = Math.min(spec.maxBodyBytes ?? host.jsonBodyMaxBytes, host.jsonBodyMaxBytes);
  return jsonRoute({ spec: { ...spec, maxBodyBytes }, deps, reportInternalError: host.reportInternalError }, { host: host.context });
}

/** Every xAI route as data, each behind the same-origin gate its spec declares. Defaults are resolved once per call, so the routes share one pending-auth cache and listener slot. Internal failures are reported through the host's reporter. */
export function xaiRoutes({ deps, host }: { readonly deps: Omit<XaiHttpDeps, 'reportInternalError'>; readonly host: XaiRouteHost }, _optional: Record<string, never> = {}): ServerRoute[] {
  const routeDeps = resolveXaiHttpDeps(withHostReporter({ deps, host }));
  const json = <I, O>(spec: JsonRouteSpec<I, O, XaiHttpDeps>): ServerRoute => hostedJsonRoute({ spec, deps: routeDeps, host });
  return [json(xaiOauthStartRoute), json(xaiOauthCompleteRoute), json(xaiOauthCancelRoute), json(xaiAuthStatusRoute), json(xaiOauthDisconnectRoute), json(xaiSearchRoute)];
}
