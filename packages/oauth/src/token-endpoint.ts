import { sanitizeUntrustedText } from "@jini-ai/core/text";
import { fromHttpResponse, fromThrown, type FailureRecord } from '@jini-ai/core/redaction';
import { TOKEN_ERROR_CODES } from './protocol-error-codes.js';
import type { TokenRequestDeps } from '@jini-ai/core/contracts/oauth';
export type { TokenRequestDeps } from '@jini-ai/core/contracts/oauth';
import { nowIso, type Clock } from '@jini-ai/core/primitives';
import {
    ClientSecretBasic, ClientSecretPost, Configuration, None, ResponseBodyError,
    allowInsecureRequests, customFetch, genericGrantRequest, refreshTokenGrant,
} from 'openid-client';
import type { OAuthRequiredArgs, OAuthOptionalArgs, OAuthEmptyArgs } from '@jini-ai/core/contracts/oauth';
import { MAX_OAUTH_RESPONSE_BYTES } from './bounded-json.js';
import { adaptOAuthResponse, mapProviderErrorCode, OAuthError } from './errors.js';
import { createOAuthCustomFetch } from './guarded-transport.js';
import type { OAuthClient, OAuthTokenSet, OAuthResource } from '@jini-ai/core/contracts/oauth';
import { applyResourceIndicators } from './resource.js';

export const DEFAULT_TOKEN_REQUEST_TIMEOUT_MS = 15000;
export interface TokenRequestInput {
    readonly tokenEndpoint: string;
    readonly client: OAuthClient;
    readonly params: Readonly<Record<string, string>>;
    readonly resource?: OAuthResource;
    readonly timeoutMs?: number;
}

/** Shared configuration for endpoint-only operations. The opaque issuer is transport metadata,
 * never a trusted identity guessed from a token URL. Only explicit OIDC validation asserts identity.
 */
export function createOAuthClientConfiguration({ client, endpoint, endpointName }: {
    readonly client: OAuthClient; readonly endpoint: URL;
    readonly endpointName: 'token_endpoint' | 'device_authorization_endpoint' | 'authorization_endpoint' | 'revocation_endpoint';
}, _optionalArgs: OAuthEmptyArgs = {}): Configuration {
    const auth = clientAuthentication(client);
    const config = new Configuration({ issuer: 'urn:jini:oauth:transport-only', [endpointName]: endpoint.href },
        client.clientId, {}, auth);
    // The guarded adapter owns the millisecond deadline through the complete body read.
    config.timeout = undefined;
    // HTTP is permitted only after the host's explicit loopback policy approves it.
    if (endpoint.protocol === 'http:') allowInsecureRequests(config);
    return config;
}

/** One grant request; upstream owns authentication, token validation and OAuth error decoding. */
export async function requestOAuthToken(requiredArgs: OAuthRequiredArgs<TokenRequestDeps & TokenRequestInput>,
    optionalArgs: OAuthOptionalArgs<TokenRequestDeps & TokenRequestInput> = {}): Promise<OAuthTokenSet> {
    const { tokenEndpoint, client, clock } = requiredArgs;
    const endpoint = requiredArgs.guard.assertSafeUrl({ raw: tokenEndpoint, label: 'token endpoint' });
    const params = new URLSearchParams(requiredArgs.params);
    applyResourceIndicators({ params, resource: optionalArgs.resource });
    const guardedFetch = createOAuthCustomFetch({
        ...requiredArgs, timeoutMs: optionalArgs.timeoutMs ?? DEFAULT_TOKEN_REQUEST_TIMEOUT_MS,
        endpointLabel: 'token endpoint', responseMessages: {
            overflowMessage: `the authorization server's response exceeded ${MAX_OAUTH_RESPONSE_BYTES} bytes`,
            overflowOperatorAction: "This provider's token endpoint is not behaving like an OAuth 2.0 endpoint.",
        },
    }, { unreachable: {
        message: `could not reach the authorization server at ${endpoint.host}`,
        operatorAction: 'Check network access to this provider, then try connecting again. Nothing was retried automatically.' } });
    const exactSecrets = [client.clientSecret, requiredArgs.params.code, requiredArgs.params.refresh_token,
        requiredArgs.params.code_verifier, requiredArgs.params.device_code, requiredArgs.params.assertion];
    let failure: FailureRecord | undefined;
    let idToken: string | undefined;
    let tokenType: string | undefined;
    let requestId: string | null = null;
    try {
        const config = createOAuthClientConfiguration({ client, endpoint, endpointName: 'token_endpoint' });
        // OAuth-only callers lack issuer/JWKS trust inputs. Keep identity data opaque until
        // explicit validation, and preserve provider token-type casing after upstream validation.
        config[customFetch] = async (url, options) => {
            const response = await guardedFetch(url, options);
            requestId = response.headers.get('x-request-id') ?? response.headers.get('request-id');
            // This response is already bounded by the guarded transport.
            if (!response.ok) failure = await fromHttpResponse({ response: response.clone() }, { exactSecrets });
            return adaptOAuthResponse({ response }, {
                project(body) {
                    if (typeof body.error_description === 'string') {
                        failure = fromThrown({ error: { status: response.status, message: body.error_description } }, { exactSecrets });
                    }
                    idToken = typeof body.id_token === 'string' && body.id_token !== '' ? body.id_token : undefined;
                    tokenType = typeof body.token_type === 'string' ? body.token_type : undefined;
                    delete body.id_token;
                },
            });
        };
        const tokens = await executeTokenGrant({ config, params });
        return projectTokenSet({ tokens, idToken, tokenType, clock });
    } catch (error) {
        if (guardedFetch.failure) throw guardedFetch.failure.error;
        const thrown = tokenRequestError({ error, failure, status: guardedFetch.status ?? 200 });
        // Keep the correlation header outside browser/model copy and discard upstream causes,
        // which can contain the entire token response or grant request.
        if (requestId) {
            const idSecrets = [client.clientSecret ?? '', ...Object.values(requiredArgs.params)];
            const safeId = sanitizeUntrustedText({ text: requestId }, { exactSecrets: idSecrets, maxLength: 96 });
            Object.defineProperty(thrown, 'cause', { value: new Error(`Vendor request ID: ${safeId}`), configurable: true });
        }
        throw thrown;
    }
}

/** Delegate one grant to upstream; removing grant_type preserves its parameter contract. */
async function executeTokenGrant({ config, params }: { config: Configuration; params: URLSearchParams }) {
    const grantType = params.get('grant_type') ?? '';
    params.delete('grant_type');
    return grantType === 'refresh_token'
        ? await refreshTokenGrant(config, params.get('refresh_token') ?? '', params)
        : await genericGrantRequest(config, grantType, params);
}

/** Narrow validated tokens while retaining opaque identity and provider casing. */
function projectTokenSet({ tokens, idToken, tokenType, clock }: {
    tokens: Awaited<ReturnType<typeof genericGrantRequest>>;
    idToken: string | undefined; tokenType: string | undefined; clock: Clock;
}): OAuthTokenSet {
    return {
        accessToken: tokens.access_token, ...(idToken === undefined ? {} : { idToken }),
        // Upstream token-response validation refuses a non-string token_type, and project() records
        // every string one before upstream lower-cases it, so a returned token set always has one here.
        refreshToken: tokens.refresh_token ?? null, tokenType: tokenType!,
        scopes: tokens.scope?.split(/[\s,]+/).filter(Boolean) ?? [],
        expiresAt: tokens.expires_in === undefined || tokens.expires_in <= 0 ? null
            : new Date(Date.parse(nowIso({ clock })) + tokens.expires_in * 1000).toISOString(),
    };
}

/** Provider protocol codes are mapped only after transport failures have been checked. */
function providerTokenError({ error, status, failure }: { error: ResponseBodyError; status: number; failure: FailureRecord | undefined }): OAuthError {
    const code = mapProviderErrorCode({ providerErrorCode: error.error });
    const recognized = TOKEN_ERROR_CODES.has(error.error);
    const interval = error.cause.interval;
    return new OAuthError({
        code, message: recognized ? `the authorization server refused the request (HTTP ${status}, ${error.error})`
            : `the authorization server returned an unrecognized error (HTTP ${status})`,
        operatorAction: code === 'OAUTH_INVALID_GRANT'
            ? "This connection's authorization is no longer valid — reconnect it in the connection settings."
            : "Check this provider's client id, secret, scopes and redirect URI, then try connecting again.",
    }, { failure: failure ?? { code, status }, providerErrorCode: recognized ? error.error : 'invalid_provider_error',
        ...(typeof interval === 'number' && Number.isFinite(interval) ? { retryAfterSeconds: interval } : {}) });
}
function clientAuthentication(client: OAuthClient) {
    if (client.authMethod === 'none') return None();
    return client.authMethod === 'client_secret_basic' ? ClientSecretBasic(client.clientSecret ?? '') : ClientSecretPost(client.clientSecret ?? '');
}
function malformedTokenMessage({ error }: { error: unknown }): string {
    const reason = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    if (reason instanceof SyntaxError) return 'the authorization server did not return a JSON object';
    return reason instanceof Error && reason.message.includes('"access_token"') ? "the authorization server's response contained no access token"
        : "the authorization server's response did not contain a supported OAuth token set";
}
function tokenRequestError({ error, status, failure }: { error: unknown; status: number; failure: FailureRecord | undefined }): OAuthError {
    if (error instanceof ResponseBodyError) return providerTokenError({ error, status, failure });
    const successful = status >= 200 && status < 300;
    const invalidInput = error instanceof TypeError;
    const malformedMessage = malformedTokenMessage({ error });
    // Never expose upstream causes: they can retain credentials, JWTs or response bodies.
    if (invalidInput && !failure) return new OAuthError({
        code: 'OAUTH_INVALID_REQUEST', message: 'the OAuth grant or client configuration is invalid',
        operatorAction: "Check this provider's client id, secret and grant parameters.",
    });
    return new OAuthError({
        code: successful ? 'OAUTH_MALFORMED_RESPONSE' : 'OAUTH_PROVIDER_REJECTED',
        message: successful ? malformedMessage
            : `the authorization server refused the request (HTTP ${status})`,
        operatorAction: successful ? 'Check that the token endpoint URL points at an OAuth 2.0 token endpoint.'
            : "Check this provider's client id, secret, scopes and redirect URI, then try connecting again.",
    }, { failure });
}
