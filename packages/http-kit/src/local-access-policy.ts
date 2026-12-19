import { randomBytes } from 'node:crypto';
import { parseExactOrigin } from '@jini-ai/core/origin-validation';
import { bearerTokenFromHeader } from '@jini-ai/core/contracts/server';
import { z } from 'zod';
import { timingSafeTokenMatch } from './api-security-middleware.js';
import { localOriginFromHeader } from './local-daemon-request.js';

export const localAccessMode = z.enum(['open', 'locked']);
export type LocalAccessMode = z.infer<typeof localAccessMode>;

export interface LocalAccessSecretStore {
  /** Trusted shell only. Never serialize this value into a tool result. */
  token(): string;
  cookie(required: { origin: string }): string;
}

export interface LocalAccessPolicy {
  readonly origin: string;
  readonly mode?: LocalAccessMode;
  /** Set in trusted host configuration if any local agent processes can run. */
  readonly localAgentsEnabled?: boolean;
  readonly secret: LocalAccessSecretStore;
}

const requestSchema = z.object({
  method: z.string().min(1),
  rawHeaders: z.array(z.string()).refine(values => values.length % 2 === 0),
  route: z.enum(['json', 'upload']).optional(),
});
export type LocalAccessRequest = z.input<typeof requestSchema>;

const refusals = {
  INVALID_POLICY: [500, 'Configure a canonical loopback HTTP(S) origin and a valid local access mode.'],
  INVALID_REQUEST: [400, 'Supply a method and complete raw header pairs for a JSON or upload route.'],
  HOST_MISSING: [400, 'The local request is missing Host.'],
  HOST_DUPLICATE: [400, 'The local request contains multiple Host headers.'],
  HOST_MISMATCH: [403, 'Host must match the bound loopback authority exactly.'],
  ORIGIN_NULL: [403, 'Opaque Origin null is forbidden on local routes.'],
  ORIGIN_MISMATCH: [403, 'Origin must match the local application origin exactly.'],
  FETCH_SITE: [403, 'Sec-Fetch-Site must be same-origin or none.'],
  JSON_REQUIRED: [415, 'State changes on JSON routes require Content-Type application/json.'],
  SECRET_MISSING: [401, 'Locked access requires a shell cookie or MCP bearer token.'],
  SECRET_INVALID: [401, 'The supplied credential does not match this launch.'],
} as const;
export type LocalAccessCode = keyof typeof refusals;
export type LocalAccessOutcome = { ok: true } | {
  ok: false; code: LocalAccessCode; status: number; message: string;
};

function refuse({ code }: { code: LocalAccessCode }): LocalAccessOutcome {
  const [status, message] = refusals[code];
  return { ok: false, status, code, message };
}

function boundOrigin({ origin }: { origin: string }) {
  // The broader daemon allowlist permits alternative hosts, which would defeat exact binding here.
  return localOriginFromHeader({ value: origin }) && parseExactOrigin({ value: origin });
}

function cookieName({ url }: { url: URL }) {
  return 'local_access_' + (url.port || (url.protocol === 'https:' ? '443' : '80'));
}

/** Mint once per listener boot. Unlike a single-use boot exchange, MCP reconnects must work. */
export function createLocalAccessSecretStore(_optional = {}): LocalAccessSecretStore {
  const token = randomBytes(32).toString('base64url');
  return {
    token: () => token,
    cookie({ origin }) {
      const url = boundOrigin({ origin });
      if (!url) throw Object.assign(new Error(refusals.INVALID_POLICY[1]), { code: 'INVALID_POLICY' });
      const secure = url.protocol === 'https:' ? '; Secure' : '';
      return cookieName({ url }) + '=' + token + '; Path=/; HttpOnly; SameSite=Strict' + secure;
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

function checkHost({ headers, url }: { headers: Headers; url: URL }): LocalAccessCode | undefined {
  const hosts = headers.get('host');
  if (!hosts) return 'HOST_MISSING';
  if (hosts.length !== 1) return 'HOST_DUPLICATE';
  if (hosts[0] !== url.host) return 'HOST_MISMATCH';
  return undefined;
}

function checkBrowser({ headers, url }: { headers: Headers; url: URL }): LocalAccessCode | undefined {
  const host = checkHost({ headers, url });
  if (host) return host;
  const origin = headers.get('origin')?.join(',');
  if (origin === 'null') return 'ORIGIN_NULL';
  if (origin !== undefined && origin !== url.origin) return 'ORIGIN_MISMATCH';
  const site = headers.get('sec-fetch-site')?.join(',');
  if (site !== undefined && !['same-origin', 'none'].includes(site)) return 'FETCH_SITE';
  return undefined;
}

function requiresJson({ method, route }: LocalAccessRequest) {
  return route !== 'upload' && !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
}

function checkSecret({ headers, url, secret }: { headers: Headers; url: URL; secret: LocalAccessSecretStore }): LocalAccessCode | undefined {
  const header = headers.get('authorization')?.join(',');
  const cookies = headers.get('cookie')?.join(';');
  if (header === undefined && cookies === undefined) return 'SECRET_MISSING';
  const prefix = cookieName({ url }) + '=';
  const cookie = cookies?.split(';').map(pair => pair.trim()).find(pair => pair.startsWith(prefix));
  const expected = secret.token();
  const candidates = [bearerTokenFromHeader({ header }), cookie?.slice(prefix.length)];
  const matches = candidates.some(presented => presented && timingSafeTokenMatch({ presented, expected }));
  return matches ? undefined : 'SECRET_INVALID';
}

/** O(header bytes). No ambient config, proxy identity, response side effects or allowlist fallback. */
export function decideLocalAccess(request: LocalAccessRequest, policy: LocalAccessPolicy): LocalAccessOutcome {
  const url = boundOrigin(policy);
  const mode = localAccessMode.default('locked').safeParse(policy.mode);
  if (!url || !mode.success) return refuse({ code: 'INVALID_POLICY' });
  const parsed = requestSchema.safeParse(request);
  if (!parsed.success) return refuse({ code: 'INVALID_REQUEST' });
  const headers = collectHeaders(parsed.data);
  const browser = checkBrowser({ headers, url });
  if (browser) return refuse({ code: browser });
  if (requiresJson(parsed.data) && !isJson({ headers })) return refuse({ code: 'JSON_REQUIRED' });
  // A host that can run agents must require a credential even if settings request open mode.
  const requiresCredential = policy.localAgentsEnabled === true || mode.data === 'locked';
  const code = requiresCredential && checkSecret({ headers, url, secret: policy.secret });
  return code ? refuse({ code }) : { ok: true };
}

function isJson({ headers }: { headers: Headers }) {
  const types = headers.get('content-type');
  return types?.length === 1 && /^application\/json\s*(?:;|$)/i.test(types[0]!);
}
