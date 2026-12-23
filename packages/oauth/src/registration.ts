import { fromThrown, type FailureRecord } from '@jini-ai/core/redaction';
import { OAUTH_PROTOCOL_ERROR_CODES } from './protocol-error-codes.js';
import type { DynamicClientRegistrationDeps, DynamicClientRegistrationInput } from '@jini-ai/core/contracts/oauth';
export type { DynamicClientRegistrationDeps, DynamicClientRegistrationInput } from '@jini-ai/core/contracts/oauth';
import { defaultOAuthMessages } from './messages.js';
import type { OAuthRequiredArgs, OAuthOptionalArgs } from '@jini-ai/core/contracts/oauth';
import {
    dynamicClientRegistrationRequest, processDynamicClientRegistrationResponse,
    customFetch, allowInsecureRequests, ResponseBodyError, OperationProcessingError, RESPONSE_IS_NOT_CONFORM,
} from 'oauth4webapi';
/** One-attempt RFC 7591 registration. Public clients use PKCE; a volunteered secret is returned for the application to protect. */
import { assertOAuthAppOptions } from "./options.js";
import { MAX_OAUTH_RESPONSE_BYTES, readOptionalString } from "./bounded-json.js";
import { adaptOAuthResponse, OAuthError } from "./errors.js";
import type { OAuthClientAuthMethod, RegisteredOAuthClient } from '@jini-ai/core/contracts/oauth';
import { createOAuthCustomFetch } from './guarded-transport.js';
export type { RegisteredOAuthClient } from '@jini-ai/core/contracts/oauth';
const DEFAULT_REGISTRATION_TIMEOUT_MS = 15000;
const MAX_CLIENT_NAME_LENGTH = 100;
const FALLBACK_CLIENT_NAME = 'OAuth client';
const SUPPORTED_AUTH_METHODS: readonly OAuthClientAuthMethod[] = ["none", "client_secret_post", "client_secret_basic"];
function readOptionalNumber(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function resolveAuthMethod({ document }: { document: Record<string, unknown> },
    input: Pick<DynamicClientRegistrationInput, "tokenEndpointAuthMethod" | "authMethodsSupported"> = {}): OAuthClientAuthMethod {
    // An echoed or requested secret-based method is unusable without a secret.
    if (readOptionalString({ value: document.client_secret }) === null) return 'none';
    const requested = input.tokenEndpointAuthMethod ?? 'none';
    const echoed = SUPPORTED_AUTH_METHODS.find(method => method === readOptionalString({ value: document.token_endpoint_auth_method }));
    if (echoed) return echoed;
    if (requested !== 'none') return requested;
    const supported = input.authMethodsSupported ?? [];
    if (supported.length === 0 || supported.includes('client_secret_basic')) return 'client_secret_basic';
    return supported.includes('client_secret_post') ? 'client_secret_post' : requested;
}
/** Endpoint-only RFC 7591: openid-client's registration adds discovery, violating one-attempt
 * semantics here. Its engine owns the request/response; the host retains identity, auth policy and cache.
 */
export async function registerOAuthClientDynamically(requiredArgs: OAuthRequiredArgs<DynamicClientRegistrationDeps & DynamicClientRegistrationInput>, optionalArgs: OAuthOptionalArgs<DynamicClientRegistrationDeps & DynamicClientRegistrationInput> = {}): Promise<RegisteredOAuthClient> {
    assertOAuthAppOptions(requiredArgs.options);
    const input = { ...optionalArgs, ...requiredArgs };
    const endpoint = input.guard.assertSafeUrl({ raw: input.registrationEndpoint, label: 'registration endpoint' });
    const guardedFetch = createOAuthCustomFetch({
        ...requiredArgs, timeoutMs: optionalArgs.timeoutMs ?? DEFAULT_REGISTRATION_TIMEOUT_MS,
        endpointLabel: 'registration endpoint', responseMessages: {
            overflowMessage: `the client registration response exceeded ${MAX_OAUTH_RESPONSE_BYTES} bytes`,
            overflowOperatorAction: "This server's dynamic client registration endpoint is not behaving like an RFC 7591 endpoint.",
        },
    }, { unreachable: {
        message: `could not reach the client registration endpoint at ${endpoint.host}`,
        operatorAction: 'Check network access to this server, then try connecting again. Nothing was retried automatically.' } });
    let failure: FailureRecord | undefined;
    try {
        // This opaque issuer is transport metadata, never a trusted identity or discovery URL.
        const response = await dynamicClientRegistrationRequest({
            issuer: 'urn:jini:oauth:transport-only', registration_endpoint: endpoint.href,
        }, registrationMetadata({ input }), {
            ...(input.initialAccessToken === undefined ? {} : { initialAccessToken: input.initialAccessToken }),
            [allowInsecureRequests]: endpoint.protocol === 'http:', [customFetch]: async (url, options) => {
                const response = await guardedFetch(url, options);
                return adaptOAuthResponse({ response }, {
                    successStatus: 201,
                    project(body) {
                        failure = providerReason({ body, status: response.status }, input);
                        // Some providers omit secret expiry; preserve facade compatibility before upstream validation.
                        if (typeof body.client_secret === 'string' && body.client_secret_expires_at === undefined)
                            body.client_secret_expires_at = 0;
                    },
                });
            },
        });
        const client = await processDynamicClientRegistrationResponse(response);
        return projectRegisteredClient({ client, input });
    } catch (error) {
        if (guardedFetch.failure) throw guardedFetch.failure.error;
        throw registrationError({ error, status: guardedFetch.status, failure }, optionalArgs);
    }
}

/** Preserve registration response narrowing and auth-policy fallback. */
function projectRegisteredClient({ client, input }: {
    client: Record<string, unknown>; input: DynamicClientRegistrationInput;
}): RegisteredOAuthClient {
    const clientId = readOptionalString({ value: client.client_id });
    if (clientId === null) throw new OAuthError({ code: 'OAUTH_MALFORMED_RESPONSE',
        message: 'the client registration response contained no client id',
        operatorAction: "This server's dynamic client registration endpoint is not behaving like an RFC 7591 endpoint." });
    return {
        clientId, clientSecret: readOptionalString({ value: client.client_secret }),
        tokenEndpointAuthMethod: resolveAuthMethod({ document: client }, input),
        registrationClientUri: readOptionalString({ value: client.registration_client_uri }),
        clientIdIssuedAt: readOptionalNumber(client.client_id_issued_at),
        clientSecretExpiresAt: readOptionalNumber(client.client_secret_expires_at),
    };
}

/** Some providers accept only letters, numbers, spaces and hyphens in a client name and refuse the
 * whole registration otherwise. Only the name sent is reduced; the caller's label and the cache
 * identity keep the original, so saved registrations are still found. */
function registrationClientName({ displayName }: { displayName: string }): string {
    const name = displayName.normalize('NFKD').replace(/\p{M}/gu, '')
        .replace(/[^a-z0-9-]+/gi, ' ').trim().slice(0, MAX_CLIENT_NAME_LENGTH).trim();
    return /[a-z0-9]/i.test(name) ? name : FALLBACK_CLIENT_NAME;
}

/** The provider's own words, masked and length-limited, for the diagnostic record only. */
function providerReason({ body, status }: { body: Record<string, unknown>; status: number },
    input: Pick<DynamicClientRegistrationInput, 'initialAccessToken'>): FailureRecord | undefined {
    if (typeof body.error_description !== 'string') return undefined;
    return fromThrown({ error: { status, message: body.error_description } }, { exactSecrets: [input.initialAccessToken] });
}

function registrationMetadata({ input }: { input: DynamicClientRegistrationDeps & DynamicClientRegistrationInput }) {
    return {
        client_name: registrationClientName({ displayName: input.options.clientDisplayName }), software_id: input.options.softwareId,
        redirect_uris: [...input.options.redirectUris],
        grant_types: [...(input.grantTypes ?? ['authorization_code', 'refresh_token'])],
        response_types: [...(input.responseTypes ?? ['code'])],
        token_endpoint_auth_method: input.tokenEndpointAuthMethod ?? 'none', application_type: 'web',
        ...(input.scopes.length === 0 ? {} : { scope: input.scopes.join(' ') }),
    };
}

function registrationRejected({ status, bodyError, failure }: {
    status: number | undefined; bodyError?: ResponseBodyError; failure: FailureRecord | undefined;
},
    optionalArgs: Pick<DynamicClientRegistrationInput, 'messages'> = {}): OAuthError {
    const recognized = bodyError !== undefined && OAUTH_PROTOCOL_ERROR_CODES.has(bodyError.error);
    return new OAuthError({
        code: 'OAUTH_PROVIDER_REJECTED',
        message: `the authorization server refused the client registration (HTTP ${status}${recognized ? `, ${bodyError.error}` : ''})`,
        operatorAction: (optionalArgs.messages ?? defaultOAuthMessages).registrationRejectedAction,
    }, { failure, ...(bodyError ? { providerErrorCode: recognized ? bodyError.error : 'invalid_provider_error' } : {}) });
}

/** Transport failure precedence remains in the caller; protocol failures retain facade text. */
function registrationError({ error, status, failure }: { error: unknown; status: number | undefined; failure: FailureRecord | undefined },
    optionalArgs: Pick<DynamicClientRegistrationInput, 'messages'> = {}): OAuthError {
    if (error instanceof OAuthError) return error;
    if (error instanceof ResponseBodyError) return registrationRejected({ status, bodyError: error, failure }, optionalArgs);
    if (error instanceof OperationProcessingError && error.code === RESPONSE_IS_NOT_CONFORM) {
        return registrationRejected({ status, failure }, optionalArgs);
    }
    return malformedRegistrationError({ error });
}
function malformedRegistrationError({ error }: { error: unknown }): OAuthError {
    const invalidInput = error instanceof TypeError;
    const missingId = error instanceof Error && error.message.includes('"client_id"');
    return new OAuthError({
        code: invalidInput ? 'OAUTH_INVALID_REQUEST' : 'OAUTH_MALFORMED_RESPONSE',
        message: invalidInput ? 'the OAuth client registration configuration is invalid'
            : missingId ? 'the client registration response contained no client id' : 'the client registration endpoint did not return a JSON object',
        operatorAction: invalidInput ? "Check this provider's registration endpoint and initial access token."
            : "This server's dynamic client registration endpoint is not behaving like an RFC 7591 endpoint.",
    });
}
