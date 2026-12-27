import { fromHttpResponse, type FailureRecord } from '@jini-ai/core/redaction';
import type { OAuthDiscoveryDeps, DiscoverAuthorizationServerInput } from '@jini-ai/core/contracts/oauth';
export type { OAuthDiscoveryDeps, DiscoverAuthorizationServerInput } from '@jini-ai/core/contracts/oauth';
import type { DiscoveredAuthorizationServer, DiscoveredOAuthConfiguration } from '@jini-ai/core/contracts/oauth';
export type { DiscoveredAuthorizationServer, DiscoveredOAuthConfiguration } from '@jini-ai/core/contracts/oauth';
import { discovery, None, allowInsecureRequests, customFetch, ClientError } from 'openid-client';
import { resourceDiscoveryRequest, processResourceDiscoveryResponse,
    // @ts-expect-error Upstream exports its skip-check sentinel at runtime but omits its public type.
    _nodiscoverycheck,
    customFetch as resourceCustomFetch, allowInsecureRequests as allowInsecureResourceRequests,
    INVALID_RESPONSE, PARSE_ERROR, RESPONSE_IS_NOT_CONFORM, RESPONSE_IS_NOT_JSON, OperationProcessingError } from 'oauth4webapi';
import type { OAuthRequiredArgs, OAuthOptionalArgs } from '@jini-ai/core/contracts/oauth';
import { trimCharsEnd } from '@jini-ai/core/primitives';
import { isNonArrayRecord } from '@jini-ai/core/records';
import { MAX_OAUTH_RESPONSE_BYTES, readOptionalString, readStringArray } from './bounded-json.js';
import { createIssuerBoundDiscoveryPolicy, type OAuthDiscoveryPolicy } from './discovery-policy.js';
import { assertOAuthResponseNotRedirect } from './endpoint-safety.js';
import { OAuthError } from './errors.js';
import { createOAuthCustomFetch } from './guarded-transport.js';
import type { OAuthUrlGuard } from '@jini-ai/core/contracts/oauth';

const DISCOVERY_TIMEOUT_MS = 10000;
export interface DiscoveredProtectedResource {
    readonly resource: string | null;
    readonly authorizationServers: readonly string[];
    readonly scopesSupported: readonly string[];
}
function readAuthParam(wwwAuthenticate: string, name: string): string | null {
    const match = new RegExp(`(?:^|[\\s,])${name}\\s*=\\s*(?:"([^"]*)"|([^\\s,"]+))`, 'i').exec(wwwAuthenticate);
    return (match?.[1] ?? match?.[2])?.trim() || null;
}
export function parseResourceMetadataUrl({ wwwAuthenticate }: { readonly wwwAuthenticate: string }): string | null {
    return readAuthParam(wwwAuthenticate, 'resource_metadata');
}
export function parseWwwAuthenticateScopes({ wwwAuthenticate }: { readonly wwwAuthenticate: string }): readonly string[] {
    return readAuthParam(wwwAuthenticate, 'scope')?.split(/[\s,]+/).filter(Boolean) ?? [];
}

async function describeRejectedMetadata(response: Response): Promise<FailureRecord> {
    // Discovery treats a 404 as an absent document. Dispose of it without waiting on a body
    // that may stream forever or whose cancellation may reject.
    if (response.status === 404) {
        void response.body?.cancel().catch(() => undefined);
        return fromHttpResponse({ response: new Response(null, { status: 404, headers: response.headers }) });
    }
    return fromHttpResponse({ response });
}

/** Refusals that mean a location answered with something other than a metadata document. */
const notMetadata = new WeakSet<OAuthError>();

async function successWithoutMetadata(response: unknown): Promise<boolean> {
    // Only an actual successful response can advance to the next location.
    if (!(response instanceof Response) || !response.ok) return false;
    try {
        return !isNonArrayRecord({ value: await response.json() });
    } catch (error) {
        // A successful empty or non-JSON response has no metadata document to validate.
        if (error instanceof SyntaxError) return true;
        throw error;
    }
}

async function isNonMetadataAnswer(error: unknown): Promise<boolean> {
    if (!(error instanceof ClientError)) return false;
    if (error.code === PARSE_ERROR || error.code === RESPONSE_IS_NOT_JSON) return true;
    // Upstream checks the status before reading the body. Classify unusual 2xx responses
    // using the already bounded response and leave JSON objects subject to that status check.
    if (error.code === RESPONSE_IS_NOT_CONFORM) {
        return successWithoutMetadata(error.cause);
    }
    // The upstream invalid-response code also covers invalid fields in a JSON object.
    if (error.code !== INVALID_RESPONSE || !(error.cause instanceof OperationProcessingError)) return false;
    const cause = { value: error.cause.cause };
    return isNonArrayRecord(cause) && Object.hasOwn(cause.value, 'body') && !isNonArrayRecord({ value: cause.value.body });
}

/** Upstream owns document processing; the host selects candidates and binds the original issuer. */
async function fetchMetadataDocument({ deps, candidate, timeoutMs }: {
    readonly deps: OAuthDiscoveryDeps; readonly candidate: URL; readonly timeoutMs: number;
}, { resource }: { readonly resource?: URL } = {}): Promise<Record<string, unknown>> {
    const fetch = createOAuthCustomFetch({
        ...deps, timeoutMs, endpointLabel: 'OAuth metadata endpoint', responseMessages: {
            overflowMessage: `the OAuth metadata document exceeded ${MAX_OAUTH_RESPONSE_BYTES} bytes`,
            overflowOperatorAction: "This server's OAuth metadata endpoint is not behaving like an RFC 8414 endpoint.",
        },
        fetchFn: async (args, options) => {
            const response = await deps.fetchFn(args, options);
            // Refuse redirects before fallback even if an injected port ignores redirect refusal.
            await assertOAuthResponseNotRedirect({ response });
            if (!response.ok) {
                const failure = await describeRejectedMetadata(response);
                throw new OAuthError({ code: 'OAUTH_PROVIDER_REJECTED',
                    message: `the OAuth metadata endpoint answered HTTP ${response.status}`,
                    operatorAction: 'This server publishes no OAuth metadata at that location.' }, { failure });
            }
            return response;
        },
    });
    try {
        if (resource) {
            // openid-client has no RFC 9728 operation; override only its engine's candidate URL.
            const response = await resourceDiscoveryRequest(resource, {
                [allowInsecureResourceRequests]: resource.protocol === 'http:',
                [resourceCustomFetch]: (_url, options) => fetch(candidate.href, options),
            });
            // MCP permits an origin/path-prefix identifier; discovery validates that binding below.
            return { ...await processResourceDiscoveryResponse(_nodiscoverycheck, response) };
        }
        const config = await discovery(candidate, 'jini-metadata-reader', {}, None(), {
            timeout: Math.ceil(timeoutMs / 1000), [customFetch]: fetch,
            ...(candidate.protocol === 'http:' ? { execute: [allowInsecureRequests] } : {}),
        });
        // Direct-document discovery leaves comparison to the exact/custom/none host policy.
        return { ...config.serverMetadata() };
    } catch (error) {
        if (fetch.failure) throw fetch.failure.error;
        // Upstream causes can retain arbitrary provider data; expose only facade copy.
        const refusal = new OAuthError({ code: 'OAUTH_MALFORMED_RESPONSE',
            message: 'the OAuth metadata endpoint did not return a JSON object',
            operatorAction: 'Check that this server publishes OAuth metadata, or type its endpoints by hand.' });
        // A malformed metadata object must still stop authorization server discovery.
        if (resource || await isNonMetadataAnswer(error)) notMetadata.add(refusal);
        throw refusal;
    }
}
function authorizationServerMetadataCandidates({ issuer }: { issuer: URL }, { allowOriginFallback = false }: { allowOriginFallback?: boolean } = {}): readonly URL[] {
    const suffix = trimCharsEnd({ text: issuer.pathname, chars: '/' });
    // Keep discovery within the requested issuer path across RFC 8414 and both OIDC layouts.
    const paths = [`/.well-known/oauth-authorization-server${suffix}`, `/.well-known/openid-configuration${suffix}`];
    if (suffix) paths.push(`${suffix}/.well-known/openid-configuration`);
    // Tenant-scoped discovery must exhaust its candidates before an explicitly permitted origin fallback.
    if (suffix && allowOriginFallback === true) paths.push('/.well-known/oauth-authorization-server', '/.well-known/openid-configuration');
    return paths.map(path => {
        // Setting the path keeps a tenant path beginning with two slashes on the issuer's origin.
        const candidate = new URL('/', issuer);
        candidate.pathname = path;
        return candidate;
    });
}
function readDiscoveredEndpoint(document: Record<string, unknown>, key: string, guard: OAuthUrlGuard): string | null {
    const endpoint = readOptionalString({ value: document[key] });
    if (endpoint !== null) guard.assertSafeUrl({ raw: endpoint, label: `discovered ${key.replaceAll('_', ' ')}` });
    return endpoint;
}
function isTerminalDiscoveryFailure(error: unknown): boolean {
    return error instanceof OAuthError && (error.code === 'OAUTH_UNSAFE_ENDPOINT' || error.code === 'OAUTH_MALFORMED_RESPONSE'
        || error.code === 'OAUTH_RESOURCE_MISMATCH');
}

/** Bind parsed metadata like MCP's checkResourceAllowed, including path-segment boundaries.
 * Throws a typed failure without echoing provider data. No I/O; O(URL length) time/space.
 */
function assertResourceAllowed({ resource, advertisedResource }: { resource: URL; advertisedResource: string }): void {
    let advertised: URL;
    try { advertised = new URL(advertisedResource); }
    catch {
        throw new OAuthError({ code: 'OAUTH_MALFORMED_RESPONSE',
            message: 'the protected resource metadata contains an invalid resource URL',
            operatorAction: 'Check the resource URL published by this server.' });
    }
    const resourcePath = resource.pathname.endsWith('/') ? resource.pathname : `${resource.pathname}/`;
    const advertisedPath = advertised.pathname.endsWith('/') ? advertised.pathname : `${advertised.pathname}/`;
    // A bare string prefix would wrongly allow /api to stand for /api-other.
    if (resource.origin !== advertised.origin || resource.pathname.length < advertised.pathname.length
        || !resourcePath.startsWith(advertisedPath)) {
        throw new OAuthError({ code: 'OAUTH_RESOURCE_MISMATCH',
            message: 'the protected resource metadata names a different server or path',
            operatorAction: 'Check that this connection uses the server URL covered by its OAuth metadata.' });
    }
}
function noMetadataError(host: string, failure: FailureRecord | undefined): OAuthError {
    return new OAuthError({ code: 'OAUTH_INVALID_REQUEST',
        message: `no OAuth authorization server metadata could be discovered for ${host}`,
        operatorAction: 'This server publishes no OAuth discovery document — type its OAuth endpoints in the connection settings.' }, { failure });
}
function discoveryFailure(error: unknown, previous: FailureRecord | undefined): FailureRecord | undefined {
    if (isTerminalDiscoveryFailure(error)) throw error;
    return error instanceof OAuthError ? error.failure ?? previous : previous;
}
export async function fetchAuthorizationServerMetadata(requiredArgs: OAuthDiscoveryDeps & {
    readonly issuer: string;
}, optionalArgs: {
    readonly timeoutMs?: number;
    readonly allowOriginFallback?: boolean;
    /** Issuer binding is enabled by default; hosts can inject their metadata policy. */
    readonly metadataPolicy?: OAuthDiscoveryPolicy;
} = {}): Promise<DiscoveredAuthorizationServer> {
    const issuer = requiredArgs.guard.assertSafeUrl({ raw: requiredArgs.issuer, label: 'authorization server issuer' });
    const policy = optionalArgs.metadataPolicy ?? createIssuerBoundDiscoveryPolicy({});
    let failure: FailureRecord | undefined;
    let nonMetadataAnswer: OAuthError | undefined;
    for (const candidate of authorizationServerMetadataCandidates({ issuer }, optionalArgs)) {
        let document: Record<string, unknown>;
        try {
            document = await fetchMetadataDocument({ deps: requiredArgs, candidate, timeoutMs: optionalArgs.timeoutMs ?? DISCOVERY_TIMEOUT_MS });
        } catch (error) {
            // A catch-all response can cover one well-known path while another serves metadata.
            if (error instanceof OAuthError && notMetadata.has(error)) nonMetadataAnswer = error;
            else failure = discoveryFailure(error, failure);
            continue;
        }
        // A policy failure is terminal and sees the unmodified document, before facade narrowing.
        policy.assertMetadata({ issuer: requiredArgs.issuer, document });
        const server = projectAuthorizationServerMetadata({ document, requiredArgs });
        if (server !== null) return server;
    }
    throw nonMetadataAnswer ?? noMetadataError(issuer.host, failure);
}
export async function discoverProtectedResourceMetadata(requiredArgs: OAuthDiscoveryDeps & {
    readonly resourceUrl: string;
}, optionalArgs: { readonly wwwAuthenticate?: string; readonly timeoutMs?: number } = {}): Promise<DiscoveredProtectedResource | null> {
    const resource = requiredArgs.guard.assertSafeUrl({ raw: requiredArgs.resourceUrl, label: 'protected resource URL' });
    const advertised = optionalArgs.wwwAuthenticate === undefined ? null : parseResourceMetadataUrl({ wwwAuthenticate: optionalArgs.wwwAuthenticate });
    const suffix = trimCharsEnd({ text: resource.pathname, chars: '/' });
    // RFC 9728 inserts the path after the well-known segment. Retain the root fallback.
    const candidates = advertised === null
        ? [...new Set([`/.well-known/oauth-protected-resource${suffix}`, '/.well-known/oauth-protected-resource'])].map(path => new URL(path, resource))
        : [requiredArgs.guard.assertSafeUrl({ raw: advertised, label: 'protected resource metadata endpoint' })];
    for (const candidate of candidates) {
        try {
            const document = await fetchMetadataDocument({ deps: requiredArgs, candidate,
                timeoutMs: optionalArgs.timeoutMs ?? DISCOVERY_TIMEOUT_MS }, { resource });
            // Upstream already requires a non-empty resource string. Keep the advertised spelling
            // for RFC 8707 instead of replacing the audience with the transport endpoint's path.
            const advertisedResource = document.resource as string;
            assertResourceAllowed({ resource, advertisedResource });
            return { resource: advertisedResource,
                authorizationServers: readStringArray({ value: document.authorization_servers }), scopesSupported: readStringArray({ value: document.scopes_supported }) };
        } catch (error) {
            // A catch-all page at one well-known location says nothing about the next one, or about
            // the authorization server: this document is optional, so keep looking.
            // An advertised location is authoritative and must surface a malformed document.
            if (isTerminalDiscoveryFailure(error) && (advertised !== null || !notMetadata.has(error as OAuthError))) throw error;
        }
    }
    return null;
}
export async function discoverAuthorizationServer(requiredArgs: OAuthRequiredArgs<OAuthDiscoveryDeps & DiscoverAuthorizationServerInput>, optionalArgs: OAuthOptionalArgs<OAuthDiscoveryDeps & DiscoverAuthorizationServerInput> = {}): Promise<DiscoveredOAuthConfiguration> {
    const resource = requiredArgs.guard.assertSafeUrl({ raw: requiredArgs.resourceUrl, label: 'protected resource URL' });
    const metadata = await discoverProtectedResourceMetadata(requiredArgs, optionalArgs);
    const scopes = optionalArgs.wwwAuthenticate === undefined ? [] : parseWwwAuthenticateScopes({ wwwAuthenticate: optionalArgs.wwwAuthenticate });
    const resourceScopes = selectResourceScopes({ scopes, metadata });
    const issuers = safeAdvertisedIssuers({ metadata, guard: requiredArgs.guard });
    // Stand-alone providers often share the resource origin; use it if no safe issuer was advertised.
    let failure: FailureRecord | undefined;
    for (const issuer of issuers.length > 0 ? issuers : [resource.origin]) {
        try {
            const server = await fetchAuthorizationServerMetadata({ ...requiredArgs, issuer }, optionalArgs);
            return { server, resourceScopes, resource: metadata?.resource ?? undefined };
        } catch (error) {
            failure = discoveryFailure(error, failure);
        }
    }
    throw noMetadataError(resource.host, failure);
}

function safeAdvertisedIssuers({ metadata, guard }: { metadata: DiscoveredProtectedResource | null; guard: OAuthDiscoveryDeps['guard'] }): string[] {
    return (metadata?.authorizationServers ?? []).filter(issuer => {
        try { guard.assertSafeUrl({ raw: issuer, label: 'authorization server issuer' }); return true; }
        catch { return false; }
    });
}

/** RFC 8414 section 2: a server that omits the field supports these two. A published list, even an
 * empty or malformed one, is read as written. */
function readGrantTypes({ value }: { value: unknown }): readonly string[] {
    return value === undefined ? ['authorization_code', 'implicit'] : readStringArray({ value });
}

/** Narrow only after the caller has applied issuer policy to the unmodified document. */
function projectAuthorizationServerMetadata({ document, requiredArgs }: {
    document: Record<string, unknown>; requiredArgs: OAuthDiscoveryDeps & { readonly issuer: string };
}): DiscoveredAuthorizationServer | null {
    const tokenEndpoint = readDiscoveredEndpoint(document, 'token_endpoint', requiredArgs.guard);
    if (tokenEndpoint === null) return null;
    return {
        issuer: readOptionalString({ value: document.issuer }) ?? requiredArgs.issuer, tokenEndpoint,
        authorizationEndpoint: readDiscoveredEndpoint(document, 'authorization_endpoint', requiredArgs.guard),
        deviceAuthorizationEndpoint: readDiscoveredEndpoint(document, 'device_authorization_endpoint', requiredArgs.guard),
        registrationEndpoint: readDiscoveredEndpoint(document, 'registration_endpoint', requiredArgs.guard),
        scopesSupported: readStringArray({ value: document.scopes_supported }), grantTypesSupported: readGrantTypes({ value: document.grant_types_supported }),
        codeChallengeMethodsSupported: readStringArray({ value: document.code_challenge_methods_supported }),
        tokenEndpointAuthMethodsSupported: readStringArray({ value: document.token_endpoint_auth_methods_supported }),
    };
}

function selectResourceScopes({ scopes, metadata }: {
    scopes: readonly string[]; metadata: DiscoveredProtectedResource | null;
}): readonly string[] {
    return scopes.length > 0 ? scopes : metadata?.scopesSupported ?? [];
}
