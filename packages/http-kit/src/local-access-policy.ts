import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { isLoopbackPeerAddress } from '@jini-ai/core/net';
import { parseExactOrigin } from '@jini-ai/core/origin-validation';
import { bearerTokenFromHeader } from '@jini-ai/core/contracts/server';
import { z } from 'zod';
import { timingSafeTokenMatch } from './api-security-middleware.js';
import { localOriginFromHeader } from './local-daemon-request.js';

export const localAccessMode = z.enum(['open', 'locked']);
export type LocalAccessMode = z.infer<typeof localAccessMode>;
const opaqueOriginMode = z.enum(['refuse', 'bearer-only']);
const shellCookieNameSchema = z.string().regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/);
const shellCookiePathSchema = z.string().regex(/^\/[\x21-\x3a\x3c-\x7e]*(?![\s\S])/);
const launcherHeaderSchema = z.string().regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+(?![\s\S])/)
  .refine(name => {
    const lower = name.toLowerCase();
    // Launcher credentials must use a dedicated field so stripping cannot change browser checks or framing.
    return !/^(?:sec-|content-|proxy-)/.test(lower) &&
      !['authorization', 'connection', 'cookie', 'host', 'origin', 'trailer', 'transfer-encoding', 'upgrade'].includes(lower);
  });
const accessModes = z.object({
  shellCookieName: shellCookieNameSchema.optional(),
  launcherCredential: z.object({
    header: launcherHeaderSchema,
    token: z.string().regex(/^[!-+\x2d-~]+(?![\s\S])/),
  }).optional(),
  mode: localAccessMode.default('locked'),
  credential: z.enum(['shell-cookie', 'mcp-bearer']).optional(),
  opaqueOrigin: opaqueOriginMode.default('refuse'),
  allowUnauthenticatedPages: z.boolean().default(false),
  localAgentsEnabled: z.boolean().default(false),
  rejectDuplicateHeaders: z.boolean().default(false),
  strictBearer: z.boolean().default(false),
  requireLoopbackPeer: z.boolean().default(false),
  caseInsensitiveAuthority: z.boolean().default(false),
});
type AccessModes = z.output<typeof accessModes>;

export interface LocalAccessSecretStore {
  /** Trusted shell only. Never serialize this value into a tool result. */
  token(): string;
  /** Optional distinct shell secret. The legacy store uses the launch token for both. */
  shellToken?(): string;
  cookie(required: { origin: string }): string;
  /** Serialize an expired cookie using the same scope as cookie(). */
  clearCookie?(required: { origin: string }): string;
}

/** A path the host names: a string matches itself and everything below it (`/internal` matches
 * `/internal/x`, not `/internals`); a RegExp is searched in the application path, so anchor it. */
export type LocalAccessPathRule = string | RegExp;

/** A route the host names. Without `methods` the rule covers every method. */
export interface LocalAccessRouteRule {
  readonly methods?: readonly string[];
  readonly path: LocalAccessPathRule;
}

export interface LocalAccessPolicy {
  readonly origin: string;
  readonly mode?: LocalAccessMode;
  /** Set in trusted host configuration if any local agent processes can run. */
  readonly localAgentsEnabled?: boolean;
  /** Defaults to 'refuse'. Only enable 'bearer-only' for previews trusted with the launch token. */
  readonly opaqueOrigin?: z.infer<typeof opaqueOriginMode>;
  /** Admit an opaque asset GET without a bearer. A returned path replaces the router-relative pathname. */
  readonly admitOpaqueAsset?: (request: {
    path: string; fetchSite?: string; fetchDest?: string; fetchMode?: string;
  }) => boolean | string | undefined;
  readonly secret: LocalAccessSecretStore;
  /** Open ordinary non-API GETs. Keep every protected read under the API prefix. */
  readonly allowUnauthenticatedPages?: boolean;
  /** Accept a launcher token from a dedicated header after browser admission checks. */
  readonly launcherCredential?: { readonly header: string; readonly token: string };
  /** Cookie name to read. Defaults to local_access_ followed by the listener port. */
  readonly shellCookieName?: string;
  /** Credential accepted in locked mode. Defaults to accepting either credential. */
  readonly credential?: 'shell-cookie' | 'mcp-bearer';
  /** Refuse repeated security-sensitive header fields before evaluating their values. */
  readonly rejectDuplicateHeaders?: boolean;
  /** Require a case-sensitive Bearer scheme, one ASCII space, and no surrounding whitespace. */
  readonly strictBearer?: boolean;
  /** Gate JSON checks on request framing and optionally exempt exact application paths.
   * Routes can also be exempted by prefix or pattern, or made to require JSON. */
  readonly jsonBodyPolicy?: {
    readonly exemptPaths?: readonly string[];
    readonly exemptRoutes?: readonly LocalAccessRouteRule[];
    /** State changes (POST, PUT, PATCH, DELETE) here need JSON even without a body. */
    readonly requiredRoutes?: readonly LocalAccessRouteRule[];
  };
  /** Refuse every request whose transport peer is not a loopback address. */
  readonly requireLoopbackPeer?: boolean;
  /** Refuse any Origin header, the application's own included, on these paths (internal callbacks). */
  readonly refuseOriginPaths?: readonly LocalAccessPathRule[];
  /** Compare Host and Origin with the bound authority without regard to letter case. */
  readonly caseInsensitiveAuthority?: boolean;
  /** Routes a direct local caller reaches without a shell cookie or bearer, such as a sign-in
   * exchange. Host, Origin, fetch metadata and JSON checks still apply. Upgrades and routes
   * that require an MCP bearer are never exempt. */
  readonly credentialExemptRoutes?: readonly LocalAccessRouteRule[];
  /** Override HTTP refusal status by reason. */
  readonly refusalStatuses?: Partial<Record<LocalAccessCode, number>>;
}

const requestSchema = z.object({
  // Custom adapters supply the transport peer; headers cannot establish locality.
  peerAddress: z.unknown().optional(),
  method: z.string().min(1),
  rawHeaders: z.array(z.string()).refine(values => values.length % 2 === 0),
  route: z.enum(['json', 'upload']).optional(),
  path: z.string().optional(),
  basePath: z.string().optional(),
  upgrade: z.boolean().optional(),
});
export type LocalAccessRequest = z.input<typeof requestSchema>;

const refusals = {
  INVALID_POLICY: [500, 'Configure a canonical loopback HTTP(S) origin and valid local access options. Security flags must be true or false.'],
  INVALID_REQUEST: [400, 'Supply a method and complete raw header pairs for a JSON or upload route.'],
  HEADER_DUPLICATE: [400, 'The local request repeats a security-sensitive header.'],
  HOST_MISSING: [400, 'The local request is missing Host.'],
  HOST_DUPLICATE: [400, 'The local request contains multiple Host headers.'],
  HOST_MISMATCH: [403, 'Host must match the bound loopback authority exactly.'],
  ORIGIN_NULL: [403, 'Opaque Origin null is forbidden on local routes.'],
  ORIGIN_NULL_TOKEN_REQUIRED: [401, 'For Origin: null, send Authorization: Bearer <token> using the current launch token.'],
  ORIGIN_MISMATCH: [403, 'Origin must match the local application origin exactly.'],
  ORIGIN_FORBIDDEN: [403, 'This route accepts no Origin header.'],
  PEER_NOT_LOOPBACK: [403, 'Only connections from this computer are accepted.'],
  FETCH_SITE: [403, 'Sec-Fetch-Site must be same-origin or none.'],
  JSON_REQUIRED: [415, 'State changes on JSON routes require Content-Type application/json.'],
  BEARER_FORMAT: [401, 'Send Authorization with the case-sensitive Bearer scheme, one space, and the launch token.'],
  DIRECT_LOCAL_REQUIRED: [401, 'Access without a credential requires a direct connection from this computer. Sign in or use the launch token.'],
  SECRET_MISSING: [401, 'Locked access requires a shell cookie or MCP bearer token.'],
  SECRET_INVALID: [401, 'The supplied credential does not match this launch.'],
  CALLBACK_FAILED: [500, 'An access callback in this server failed, so the request was refused. ' +
    'The server log names the callback.'],
} as const;
export type LocalAccessCode = keyof typeof refusals;
export type LocalAccessOutcome = { ok: true; rewritePath?: string; launcher?: true } | {
  ok: false; code: LocalAccessCode; status: number; message: string;
};

function refuse({ code, policy }: { code: LocalAccessCode; policy: LocalAccessPolicy }): LocalAccessOutcome {
  const [status, message] = refusals[code];
  return { ok: false, status: policy.refusalStatuses?.[code] ?? status, code, message };
}

/**
 * Refuse a request when a host access callback throws. The exception can quote request input or a
 * credential, so the response omits it and the log keeps only its class and code.
 */
export function refuseFailedCallback({ callback, error, policy }: {
  callback: 'admitOpaqueAsset' | 'credentialForRequest' | 'isUpload'; error: unknown; policy: LocalAccessPolicy;
}): LocalAccessOutcome {
  logFailedCallback({ callback, error });
  return refuse({ code: 'CALLBACK_FAILED', policy });
}

const logger = createConsoleLogger({ prefix: '[@jini-ai/http-kit]' });

/** Log a host callback's exception without its message. */
export function logFailedCallback({ callback: source, error }: {
  callback: 'admitOpaqueAsset' | 'credentialForRequest' | 'isUpload' | 'onLauncherRequest' | 'refusalBody'; error: unknown;
}): void {
  logger.error({ message: `local access callback failed (${source})` }, { error });
}

function boundOrigin({ origin }: { origin: string }) {
  // The broader daemon allowlist permits alternative hosts, which would defeat exact binding here.
  return localOriginFromHeader({ value: origin }) && parseExactOrigin({ value: origin });
}

function defaultCookieName({ url }: { url: URL }) {
  return 'local_access_' + (url.port || (url.protocol === 'https:' ? '443' : '80'));
}

function shellCookieScope(origin: string, path: string, name?: string) {
  const url = boundOrigin({ origin });
  if (!url) throw Object.assign(new Error(refusals.INVALID_POLICY[1]), { code: 'INVALID_POLICY' });
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return {
    name: name ?? defaultCookieName({ url }),
    attributes: '; Path=' + path + '; HttpOnly; SameSite=Strict' + secure,
  };
}

/** Mint once per listener boot. Unlike a single-use boot exchange, MCP reconnects must work. */
export function createLocalAccessSecretStore(
  { separateShellToken = false, bearerToken, shellCookieName, shellCookiePath = '/' }: {
    separateShellToken?: boolean; bearerToken?: string; shellCookieName?: string; shellCookiePath?: string;
  } = {},
): LocalAccessSecretStore & Required<Pick<LocalAccessSecretStore, 'clearCookie'>> {
  // Cookie names must be HTTP tokens so they cannot introduce Set-Cookie attributes.
  const configuredName = shellCookieNameSchema.optional().parse(shellCookieName);
  // The path is validated separately because it is also inserted into Set-Cookie.
  const configuredPath = shellCookiePathSchema.parse(shellCookiePath);
  const token = bearerToken ?? randomBytes(32).toString('base64url');
  const shell = separateShellToken ? randomBytes(32).toString('base64url') : token;
  const scope = (origin: string) => shellCookieScope(origin, configuredPath, configuredName);
  return {
    token: () => token,
    shellToken: () => shell,
    cookie({ origin }) {
      const { name, attributes } = scope(origin);
      return name + '=' + shell + attributes;
    },
    clearCookie({ origin }) {
      const { name, attributes } = scope(origin);
      return name + '=' + attributes + '; Max-Age=0';
    },
  };
}

type Headers = Map<string, string[]>;

function collectHeaders({ rawHeaders }: LocalAccessRequest): Headers {
  // Node discards duplicate Host fields in req.headers before middleware gets control.
  const headers: Headers = new Map();
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const key = rawHeaders[i]!.toLowerCase();
    const values = headers.get(key) ?? [];
    values.push(rawHeaders[i + 1]!);
    headers.set(key, values);
  }
  return headers;
}

/** The spelling compared with the bound authority or origin, which URL parsing already lowercased. */
function authorityValue(value: string, caseInsensitive: boolean) {
  return caseInsensitive ? value.toLowerCase() : value;
}

function checkHost({ headers, url, modes }: { headers: Headers; url: URL; modes: AccessModes }): LocalAccessCode | undefined {
  const hosts = headers.get('host');
  if (!hosts) return 'HOST_MISSING';
  if (hosts.length !== 1) return 'HOST_DUPLICATE';
  if (authorityValue(hosts[0]!, modes.caseInsensitiveAuthority) !== url.host) return 'HOST_MISMATCH';
  return undefined;
}

function allowsFetchSite({ headers, opaque }: { headers: Headers; opaque: boolean }) {
  const site = headers.get('sec-fetch-site')?.join(',');
  // Browsers can classify an opaque frame as cross-site even when the local shell hosts it.
  if (site === 'cross-site') return opaque;
  return site === undefined || site === 'same-origin' || site === 'none';
}

function hasFramedBody(headers: Headers) {
  if (headers.has('transfer-encoding')) return true;
  const length = headers.get('content-length');
  // Chunked bodies can only be measured after reading the stream. Treat ambiguous lengths as body framing too.
  return length !== undefined && (length.length !== 1 || !/^0+(?![\s\S])/.test(length[0]!));
}

function matchesPath(rule: LocalAccessPathRule, path: string) {
  // `search` ignores a global pattern's lastIndex, so a shared RegExp answers the same every time.
  if (typeof rule !== 'string') return path.search(rule) !== -1;
  return path === rule || path.startsWith(rule.endsWith('/') ? rule : rule + '/');
}

function matchesRoute(rules: readonly LocalAccessRouteRule[] | undefined, method: string, path: string) {
  return rules?.some(rule => (rule.methods?.some(name => name.toUpperCase() === method.toUpperCase()) ?? true) &&
    matchesPath(rule.path, path)) === true;
}

function requiresJsonAlways(jsonPolicy: NonNullable<LocalAccessPolicy['jsonBodyPolicy']>, method: string, path: string | undefined) {
  return path !== undefined && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) &&
    matchesRoute(jsonPolicy.requiredRoutes, method, path);
}

function requiresJson(request: LocalAccessRequest, headers: Headers, policy: LocalAccessPolicy) {
  if (request.route === 'upload') return false;
  const method = request.method.toUpperCase();
  const jsonPolicy = policy.jsonBodyPolicy;
  if (!jsonPolicy) return !['GET', 'HEAD', 'OPTIONS'].includes(method);
  const path = applicationPath(request);
  if (requiresJsonAlways(jsonPolicy, method, path)) return true;
  if (!hasFramedBody(headers)) return false;
  if (path === undefined) return true;
  if (jsonPolicy.exemptPaths?.includes(path)) return false;
  // A prefix or pattern must not exempt a target that a router could resolve elsewhere.
  return hasDotSegment(path) || !matchesRoute(jsonPolicy.exemptRoutes, method, path);
}

function applicationPath(request: LocalAccessRequest) {
  return isOriginPath(request.path) ? (request.basePath ?? '') + request.path : undefined;
}

function checkSecret({ headers, url, policy, modes }: {
  headers: Headers; url: URL; policy: LocalAccessPolicy; modes: AccessModes;
}): LocalAccessCode | undefined {
  const authorization = headers.get('authorization')?.join(',');
  const cookies = headers.get('cookie')?.join(';');
  const { credential } = modes;
  // An explicitly authenticated agent request must not be treated as a shell request.
  if (credential === 'shell-cookie' && authorization !== undefined) return 'SECRET_INVALID';
  if (authorization === undefined && cookies === undefined) return 'SECRET_MISSING';
  const bearerRefusal = checkPresentedBearer(authorization, modes.strictBearer, policy.secret);
  // Cookie fallback applies only to a missing or nonmatching bearer, never to strict syntax errors.
  if (!bearerRefusal || bearerRefusal === 'BEARER_FORMAT' || credential === 'mcp-bearer') return bearerRefusal;
  return checkShellCookie({ cookies, url, modes, secret: policy.secret });
}

function checkPresentedBearer(authorization: string | undefined, strictBearer: boolean, secret: LocalAccessSecretStore): LocalAccessCode | undefined {
  const presented = readBearer(authorization, strictBearer);
  // Strict hosts need a separate error for header syntax even when a cookie is present.
  if (strictBearer && authorization !== undefined && presented === null) return 'BEARER_FORMAT';
  return matchesBearer(presented, secret) ? undefined : 'SECRET_INVALID';
}

function readBearer(header: string | undefined, strict = false): string | null {
  // Use an absolute end assertion so even a final line break is refused.
  if (strict) return /^Bearer ([^\s,]+)(?![\s\S])/.exec(header ?? '')?.[1] ?? null;
  return bearerTokenFromHeader({ header });
}

function matchesBearer(presented: string | null, secret: LocalAccessSecretStore): boolean {
  return !!presented && timingSafeTokenMatch({ presented, expected: secret.token() });
}

/**
 * Whether a Cookie header carries this launch's shell cookie exactly once. For hosts that check the
 * cookie outside `decideLocalAccess`, such as a lock screen. The name defaults to
 * `local_access_` followed by the origin's port. False for a non-loopback origin.
 */
export function hasLocalAccessShellCookie(
  { cookieHeader, origin, secret }: {
    cookieHeader: string | undefined; origin: string; secret: Pick<LocalAccessSecretStore, 'token' | 'shellToken'>;
  },
  { shellCookieName }: { shellCookieName?: string } = {},
): boolean {
  const url = boundOrigin({ origin });
  if (!url) return false;
  const matches = shellCookieValues(cookieHeader ?? '', shellCookieName ?? defaultCookieName({ url }));
  return matches.length === 1 && !verifyShellToken(matches[0], secret);
}

function shellCookieValues(cookies: string, name: string) {
  const prefix = name + '=';
  return cookies.split(';').map(pair => pair.trim()).filter(pair => pair.startsWith(prefix))
    .map(pair => pair.slice(prefix.length));
}

function checkShellCookie({ cookies, url, modes, secret }: {
  cookies: string | undefined; url: URL; modes: AccessModes; secret: LocalAccessSecretStore;
}): LocalAccessCode | undefined {
  if (cookies === undefined) return 'SECRET_INVALID';
  const matches = shellCookieValues(cookies, modes.shellCookieName ?? defaultCookieName({ url }));
  const strict = modes.credential !== undefined || modes.rejectDuplicateHeaders;
  // Multiple values for the same session cookie are ambiguous across parsers.
  if (strict && matches.length > 1) return 'HEADER_DUPLICATE';
  return verifyShellToken(matches[0], secret);
}

function verifyShellToken(presented: string | undefined, secret: Pick<LocalAccessSecretStore, 'token' | 'shellToken'>): LocalAccessCode | undefined {
  const expected = secret.shellToken?.() ?? secret.token();
  return presented && timingSafeTokenMatch({ presented, expected }) ? undefined : 'SECRET_INVALID';
}

function repeatsSecurityHeader(headers: Headers): boolean {
  return ['origin', 'sec-fetch-site', 'content-type', 'cookie', 'authorization']
    .some(name => (headers.get(name)?.length ?? 0) > 1);
}

function checkOrigin({ headers, origin, url, modes, policy }: {
  headers: Headers;
  origin: string | undefined;
  url: URL;
  modes: AccessModes;
  policy: LocalAccessPolicy;
}): LocalAccessCode | undefined {
  if (origin !== 'null') {
    return origin !== undefined && authorityValue(origin, modes.caseInsensitiveAuthority) !== url.origin
      ? 'ORIGIN_MISMATCH' : undefined;
  }
  if (modes.opaqueOrigin === 'refuse' || modes.credential === 'shell-cookie') return 'ORIGIN_NULL';
  const authorization = headers.get('authorization');
  // Opaque requests always require exactly one Authorization field.
  const presented = authorization?.length === 1 ? readBearer(authorization[0], modes.strictBearer) : null;
  if (!matchesBearer(presented, policy.secret)) {
    return 'ORIGIN_NULL_TOKEN_REQUIRED';
  }
  return undefined;
}

function isOrdinaryGet(request: LocalAccessRequest, headers: Headers) {
  return request.method === 'GET' && !request.upgrade && !headers.has('upgrade') &&
    !headers.get('connection')?.join(',').split(',').some(value => value.trim().toLowerCase() === 'upgrade');
}

function isOriginPath(path: string | undefined): path is string {
  return path !== undefined && /^\/(?!\/)[A-Za-z0-9._~!$&'()*+,;=:@%/-]*(?![\s\S])/.test(path);
}

// Routers and file servers may decode these spellings and resolve the result to a different path.
function hasDotSegment(path: string) {
  return path.split(/\/|\\|%2f|%5c/i).some(segment => /^(?:\.|%2e){1,2}$/i.test(segment));
}

function isPublicPage(request: LocalAccessRequest, headers: Headers, modes: AccessModes) {
  if (modes.credential === 'mcp-bearer' || !modes.allowUnauthenticatedPages || !isOrdinaryGet(request, headers)) {
    return false;
  }
  const path = applicationPath(request);
  // Treat ambiguous targets as protected because downstream routers may normalize them.
  if (!isOriginPath(path) || /[%:;]/.test(path) || path.includes('//')) return false;
  return !/^\/api(?:\/|$)/i.test(path) && !hasDotSegment(path);
}

function isExternalPageNavigation(headers: Headers) {
  const site = headers.get('sec-fetch-site')?.join(',');
  if (site !== 'cross-site' && site !== 'same-site') return false;
  return !headers.has('origin') && headers.get('sec-fetch-mode')?.join(',') === 'navigate' &&
    headers.get('sec-fetch-dest')?.join(',') === 'document';
}

const assetMetadataHeaders = {
  fetchSite: 'sec-fetch-site', fetchDest: 'sec-fetch-dest', fetchMode: 'sec-fetch-mode',
} as const;

function opaqueAssetMetadata(headers: Headers) {
  const metadata: Partial<Record<keyof typeof assetMetadataHeaders, string>> = {};
  for (const [key, name] of Object.entries(assetMetadataHeaders)) {
    const values = headers.get(name);
    if (!values) continue;
    // The host must see unambiguous browser metadata when deciding whether to serve the asset.
    if (values.length > 1) return undefined;
    metadata[key as keyof typeof assetMetadataHeaders] = values[0]!;
  }
  return metadata;
}

function isAssetRequest(request: LocalAccessRequest, headers: Headers) {
  return isOrdinaryGet(request, headers) && !headers.has('authorization') && !hasFramedBody(headers);
}

function isAssetPath(path: string | undefined): path is string {
  return isOriginPath(path) && !hasDotSegment(path);
}

function assetOutcome(result: boolean | string | undefined) {
  if (result === true) return { ok: true } as const;
  if (typeof result === 'string' && isAssetPath(result)) {
    return { ok: true, rewritePath: result } as const;
  }
  return undefined;
}

function admitOpaqueAsset(
  request: LocalAccessRequest, headers: Headers, policy: LocalAccessPolicy, directLocal: boolean,
): LocalAccessOutcome | undefined {
  const { path } = request;
  if (!policy.admitOpaqueAsset || !isAssetPath(path) || !isAssetRequest(request, headers)) return undefined;
  const metadata = opaqueAssetMetadata(headers);
  if (!metadata) return undefined;
  if (!directLocal) return refuse({ code: 'DIRECT_LOCAL_REQUIRED', policy });
  try {
    return assetOutcome(policy.admitOpaqueAsset({ path, ...metadata }));
  } catch (error) {
    return refuseFailedCallback({ callback: 'admitOpaqueAsset', error, policy });
  }
}

function checkRequestHeaders(
  request: LocalAccessRequest,
  url: URL,
  modes: AccessModes,
  policy: LocalAccessPolicy,
): LocalAccessOutcome {
  const headers = collectHeaders(request);
  if (modes.requireLoopbackPeer && !isLoopbackPeerAddress({ address: request.peerAddress })) {
    return refuse({ code: 'PEER_NOT_LOOPBACK', policy });
  }
  const host = checkHost({ headers, url, modes });
  if (host) return refuse({ code: host, policy });
  // Raw values remain available here even when Node merges or discards duplicates.
  if (modes.rejectDuplicateHeaders && repeatsSecurityHeader(headers)) {
    return refuse({ code: 'HEADER_DUPLICATE', policy });
  }
  return checkBrowserRequest({ request, headers, url, modes, policy });
}

function isDirectLocalRequest(request: LocalAccessRequest, headers: Headers): boolean {
  // A loopback proxy hides the original peer, so forwarding metadata requires a credential too.
  return isLoopbackPeerAddress({ address: request.peerAddress }) &&
    !['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'via']
      .some(name => headers.has(name));
}

function checkBrowserRequest({ request, headers, url, modes, policy }: {
  request: LocalAccessRequest; headers: Headers; url: URL;
  modes: AccessModes; policy: LocalAccessPolicy;
}): LocalAccessOutcome {
  const origin = headers.get('origin')?.join(',');
  if (origin !== undefined && refusesOrigin(request, policy)) return refuse({ code: 'ORIGIN_FORBIDDEN', policy });
  const opaque = origin === 'null';
  const fetchAllowed = allowsFetchSite({ headers, opaque });
  const directLocal = isDirectLocalRequest(request, headers);
  if (opaque && fetchAllowed && modes.credential !== 'mcp-bearer' && !hasLauncherHeader(headers, modes)) {
    const asset = admitOpaqueAsset(request, headers, policy, directLocal);
    if (asset) return asset;
  }
  const originRefusal = checkOrigin({ headers, origin, url, modes, policy });
  if (originRefusal) return refuse({ code: originRefusal, policy });
  return checkRouteAccess({ request, headers, url, policy, opaque, modes, fetchAllowed, directLocal });
}

function refusesOrigin(request: LocalAccessRequest, policy: LocalAccessPolicy) {
  // Match the raw target even when it is unusual: an unmatched spelling must not slip past a refusal.
  const path = (request.basePath ?? '') + (request.path ?? '');
  return policy.refuseOriginPaths?.some(rule => matchesPath(rule, path)) === true;
}

function isCredentialExempt(request: LocalAccessRequest, modes: AccessModes, policy: LocalAccessPolicy) {
  if (request.upgrade || modes.credential === 'mcp-bearer') return false;
  const path = applicationPath(request);
  return path !== undefined && !hasDotSegment(path) && matchesRoute(policy.credentialExemptRoutes, request.method, path);
}

function hasLauncherHeader(headers: Headers, modes: AccessModes) {
  return modes.launcherCredential !== undefined && headers.has(modes.launcherCredential.header.toLowerCase());
}

function checkLauncher(headers: Headers, modes: AccessModes, policy: LocalAccessPolicy): LocalAccessOutcome | undefined {
  const credential = modes.launcherCredential;
  // A bearer route names the one credential it accepts, so the launcher header cannot stand in for it.
  if (!credential || modes.credential === 'mcp-bearer') return undefined;
  const values = headers.get(credential.header.toLowerCase());
  if (!values) return undefined;
  if (values.length !== 1) return refuse({ code: 'HEADER_DUPLICATE', policy });
  // Fixed-size digests let the native comparison run even when the token lengths differ.
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(values[0]!), digest(credential.token))
    ? { ok: true, launcher: true }
    : refuse({ code: 'SECRET_INVALID', policy });
}

function checkRouteAccess({ request, headers, url, policy, opaque, modes, fetchAllowed, directLocal }: {
  request: LocalAccessRequest; headers: Headers; url: URL; policy: LocalAccessPolicy;
  opaque: boolean; modes: AccessModes; fetchAllowed: boolean; directLocal: boolean;
}): LocalAccessOutcome {
  const publicPage = !opaque && isPublicPage(request, headers, modes);
  if (!fetchAllowed && !allowsExternalPage(headers, modes, publicPage)) {
    return refuse({ code: 'FETCH_SITE', policy });
  }
  if (requiresJson(request, headers, policy) && !isJson({ headers })) return refuse({ code: 'JSON_REQUIRED', policy });
  const exempt = isCredentialExempt(request, modes, policy);
  return finishRouteAccess({ headers, url, policy, opaque, modes, publicPage, exempt, directLocal });
}

function allowsExternalPage(headers: Headers, modes: AccessModes, publicPage: boolean) {
  // The navigation exception is for public content and must not admit a launcher identity.
  return publicPage && !hasLauncherHeader(headers, modes) && isExternalPageNavigation(headers);
}

function finishRouteAccess({ headers, url, policy, opaque, modes, publicPage, exempt, directLocal }: {
  headers: Headers; url: URL; policy: LocalAccessPolicy;
  opaque: boolean; modes: AccessModes; publicPage: boolean; exempt: boolean; directLocal: boolean;
}): LocalAccessOutcome {
  const launcher = checkLauncher(headers, modes, policy);
  if (launcher) return launcher;
  // Opaque requests already passed the bearer check, even in open mode.
  if (opaque) return { ok: true };
  const anonymousRoute = publicPage || exempt || allowsAnonymousMode(modes);
  if (anonymousRoute && directLocal) return { ok: true };
  const code = checkSecret({ headers, url, policy, modes });
  if (!code) return { ok: true };
  return refuse({ code: anonymousRoute && code === 'SECRET_MISSING' ? 'DIRECT_LOCAL_REQUIRED' : code, policy });
}

function allowsAnonymousMode(modes: AccessModes): boolean {
  // A host that can run agents must require a credential even if settings request open mode.
  return modes.mode === 'open' && modes.credential !== 'mcp-bearer' && !modes.localAgentsEnabled;
}

/**
 * Refuse Origin: null by default. With 'bearer-only', opaque requests must present
 * the launch bearer in both modes. A shell cookie cannot authenticate a preview.
 * A direct local opaque GET can instead be admitted by the asset callback.
 * O(header bytes). No ambient config, proxy identity, response side effects or allowlist fallback.
 */
export function decideLocalAccess(request: LocalAccessRequest, policy: LocalAccessPolicy): LocalAccessOutcome {
  const url = boundOrigin(policy);
  const modes = accessModes.safeParse(policy);
  if (!url || !modes.success) return refuse({ code: 'INVALID_POLICY', policy });
  const parsed = requestSchema.safeParse(request);
  if (!parsed.success) return refuse({ code: 'INVALID_REQUEST', policy });
  return checkRequestHeaders(parsed.data, url, modes.data, policy);
}

function isJson({ headers }: { headers: Headers }) {
  const types = headers.get('content-type');
  return types?.length === 1 && /^application\/json\s*(?:;|$)/i.test(types[0]!);
}
