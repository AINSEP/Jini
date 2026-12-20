import type { OAuthClient, RegisteredOAuthClient } from '@jini-ai/core/contracts/oauth';
import type { SealedSecret } from '@jini-ai/core/contracts/vault';

export type GrantKey = { owner: string; server: string; incarnation: string; grant: string };

export type IssuanceV2 = {
  schema: 2;
  key: GrantKey;
  issuer: string;
  client: OAuthClient;
  registration: { kind: 'static'; revision: string } |
    { kind: 'dynamic'; endpoint: string; registered: RegisteredOAuthClient } |
    { kind: 'legacy-verified'; clientKind?: 'static' };
  tokenEndpoint: string;
  resource: string | null;
  scopes: readonly string[];
};

export type GrantRevision = { editVersion: number; grantRevision: number };
export type GrantVersion = GrantRevision & { sealedOAuth: SealedSecret };
export type GrantState = 'usable' | 'blocked' | 'in-flight';

export type GrantRead =
  | { kind: 'sealed'; envelope: SealedSecret; revision: GrantRevision; schema: 1 | 2; state: GrantState }
  | { kind: 'empty'; revision: GrantRevision }
  | { kind: 'corrupt'; revision: GrantRevision }
  | { kind: 'unavailable'; cause: unknown; retryable: true };

export type GrantWrite =
  | { sealedOAuth: SealedSecret; schema: 2 }
  | { blocked: true }
  | { inFlight: true }
  | { revoked: true };
export type GrantCutover = 'migrated' | 'current' | 'reauthorize' | 'conflict';

/** Evidence authenticated against the sealed v1 row before issuer discovery. */
type LegacyIssuanceFields = Pick<IssuanceV2, 'key' | 'client' | 'tokenEndpoint' | 'scopes'> & {
  issuer?: never;
  registration?: never;
};

/** Evidence authenticated against the sealed v1 row, including proof of dynamic registration. */
export type LegacyDynamicIssuance = LegacyIssuanceFields & { kind: 'legacy-dynamic'; resource: string };
/** An absent or null resource records authenticated omission at issuance. */
export type LegacyStaticIssuance = LegacyIssuanceFields & { kind: 'legacy-static'; resource?: string | null };
export type LegacyIssuance = LegacyDynamicIssuance | LegacyStaticIssuance;

export interface IssuanceSource {
  /** Authenticates issuance against this exact grant and sealed version before returning evidence. */
  verified(key: GrantKey, prior: GrantVersion): Promise<IssuanceV2 | LegacyIssuance | null>;
}

export interface GrantFence {
  exclusive<T>(key: GrantKey, work: (epoch: number) => Promise<T>): Promise<T>;
  read(key: GrantKey): Promise<GrantRead>;
  replace(
    key: GrantKey, epoch: number, prior: Extract<GrantRead, { kind: 'sealed' | 'empty' }>,
    next: GrantWrite,
  ): Promise<boolean>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function exactKey(value: unknown, key: GrantKey): boolean {
  // Each coordinate is required because a valid envelope may belong to a different grant.
  const coordinates = ['owner', 'server', 'incarnation', 'grant'] as const;
  return isRecord(value) && coordinates.every(coordinate =>
    isNonemptyString(value[coordinate]) && value[coordinate] === key[coordinate]);
}

function absoluteUrl(value: unknown): URL | null {
  // URL parsing strips whitespace and normalizes backslashes. Retain only unambiguous evidence.
  if (!isNonemptyString(value) || /[\u0000-\u0020\u007f\\#]/u.test(value)) return null;
  return URL.canParse(value) ? new URL(value) : null;
}

function isEndpoint(value: unknown): boolean {
  // The URL parser accepts special-scheme forms without an authority delimiter.
  if (typeof value !== 'string' || !/^https:\/\//iu.test(value)) return false;
  const url = absoluteUrl(value);
  return url !== null && url.username === '' && url.password === '';
}

function isClient(value: unknown): value is OAuthClient {
  // The auth method determines whether there must be a secret and how it is sent.
  if (!isRecord(value) || !isNonemptyString(value.clientId)) return false;
  const hasSecret = typeof value.clientSecret === 'string' && value.clientSecret.length > 0;
  if (value.authMethod === 'none') return value.clientSecret === undefined || hasSecret;
  return (value.authMethod === 'client_secret_basic' || value.authMethod === 'client_secret_post') && hasSecret;
}

function isRegistrationTime(value: unknown): boolean {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
}

function isRegistrationResponse(value: unknown, client: OAuthClient): boolean {
  return isRecord(value)
    && value.clientId === client.clientId
    && value.clientSecret === (client.clientSecret ?? null)
    && value.tokenEndpointAuthMethod === client.authMethod
    && (value.registrationClientUri === null || isEndpoint(value.registrationClientUri))
    && isRegistrationTime(value.clientIdIssuedAt)
    && isRegistrationTime(value.clientSecretExpiresAt);
}

function isRegistration(value: unknown, client: OAuthClient): boolean {
  // A static configuration revision cannot stand in for the original dynamic response.
  if (!isRecord(value)) return false;
  if (value.kind === 'static') return isNonemptyString(value.revision);
  // Legacy cutover authenticates the client separately from the missing registration response.
  if (value.kind === 'legacy-verified') return isLegacyRegistration(value);
  return value.kind === 'dynamic' && isEndpoint(value.endpoint) && isRegistrationResponse(value.registered, client);
}

function isLegacyRegistration(value: Record<string, unknown>): boolean {
  const fieldCount = Object.keys(value).length;
  // Dynamic grants already sealed with only the marker must remain readable.
  if (fieldCount === 1) return value.clientKind === undefined;
  return fieldCount === 2 && value.clientKind === 'static';
}

function isScopeList(value: unknown): boolean {
  return Array.isArray(value) && Array.from(value).every(scope =>
    typeof scope === 'string' && /^[\x21\x23-\x5b\x5d-\x7e]+$/u.test(scope));
}

function isResource(value: unknown): boolean {
  // Only a proven omission may use null. RFC 8707 also permits non-HTTP absolute URIs.
  if (value === null) return true;
  const url = absoluteUrl(value);
  return url !== null && url.username === '' && url.password === '';
}

/** Validates authenticated evidence before it can be sealed or used. The host authenticates its source
 * and enforces egress policy independently at send time.
 */
export function matchesIssuance(value: unknown, key: GrantKey): value is IssuanceV2 {
  return isRecord(value) && value.schema === 2 && exactKey(value.key, key)
    && isEndpoint(value.issuer) && isEndpoint(value.tokenEndpoint)
    && isClient(value.client) && isRegistration(value.registration, value.client)
    && isResource(value.resource) && isScopeList(value.scopes);
}

/** Require the original client, audience and scopes before doing any network I/O. */
export function matchesLegacyIssuance(value: unknown, key: GrantKey): value is LegacyIssuance {
  return isRecord(value) && isLegacyKind(value.kind) && exactKey(value.key, key)
    && value.issuer === undefined && value.registration === undefined
    && isClient(value.client) && isEndpoint(value.tokenEndpoint)
    && isLegacyResource(value.kind, value.resource) && isScopeList(value.scopes);
}

function isLegacyKind(kind: unknown): boolean {
  return kind === 'legacy-dynamic' || kind === 'legacy-static';
}

function isLegacyResource(kind: unknown, resource: unknown): boolean {
  // Only static grants may provide authenticated evidence that no resource was issued.
  if (kind === 'legacy-static' && resource == null) return true;
  return typeof resource === 'string' && isResource(resource);
}
