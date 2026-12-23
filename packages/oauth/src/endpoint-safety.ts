import type { OAuthRequiredArgs, OAuthOptionalArgs } from '@jini-ai/core/contracts/oauth';
import { trimCharsEnd } from '@jini-ai/core/primitives';
import { classifyAddressLiteral, isDeployedApiHostname } from '@jini-ai/core/net';
import type { OAuthAddressPolicyPort } from './dns-pinned-transport.js';
import { OAuthError } from './errors.js';
import type { OAuthUrlGuard } from '@jini-ai/core/contracts/oauth';
/** Application policy must check outbound destinations; a paired fetch port must enforce DNS at connection time. */
export interface OAuthUrlGuardOptions {
    readonly assertAllowed: (requiredArgs: {
        readonly url: URL;
        readonly label: string;
    }) => void;
    /** Test/development exception for localhost, the full 127.0.0.0/8 range, ::1 and mapped IPv6 loopback. */
    readonly allowLoopbackHttp?: boolean;
    /** Refuse URLs naming localhost, a `.local` name, or a private, loopback, link-local or reserved
     * address. Off by default. This reads the URL only: pair it with a transport that checks the
     * resolved address (see {@link createOAuthPublicAddressPolicy}). */
    readonly publicTargetsOnly?: boolean;
    /** Exact hostnames or IP literals that `publicTargetsOnly` still permits, such as a LAN server. */
    readonly allowedPrivateHosts?: readonly string[];
}
function normalizedHost(hostname: string): string {
    return trimCharsEnd({ text: hostname.toLowerCase().replace(/^\[|\]$/g, ''), chars: '.' });
}
function isListedHost(hostname: string, listed: readonly string[] = []): boolean {
    const host = normalizedHost(hostname);
    return listed.some(entry => normalizedHost(entry) === host);
}
export function isLoopbackHost({ hostname }: { hostname: string }, _optionalArgs: Record<string, never> = {}): boolean {
    const host = normalizedHost(hostname);
    // URL parsing canonicalizes IPv4 and mapped IPv6; recognize their full loopback range.
    // This only gates plaintext. The required host policy still approves the destination.
    return host === 'localhost' || host === '::1'
        || /^127\.\d+\.\d+\.\d+$/.test(host) || /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(host);
}
type UrlRefusal = readonly [reason: string, action: string];
function schemeRefusal(url: URL, options: OAuthUrlGuardOptions): UrlRefusal | undefined {
    // Discovery, registration and token traffic can carry secrets; plaintext would expose
    // them before any protocol check could help. Local development is an explicit exception.
    if (url.protocol === 'https:') return undefined;
    if (options.allowLoopbackHttp === true && url.protocol === 'http:' && isLoopbackHost({ hostname: url.hostname })) return undefined;
    return ['must use https (http is permitted only for loopback)', 'Use an https:// URL for this provider.'];
}
function targetRefusal({ hostname }: URL, options: OAuthUrlGuardOptions): UrlRefusal | undefined {
    if (options.publicTargetsOnly !== true || isDeployedApiHostname({ hostname })) return undefined;
    if (options.allowLoopbackHttp === true && isLoopbackHost({ hostname })) return undefined;
    if (isListedHost(hostname, options.allowedPrivateHosts)) return undefined;
    return ['targets a local, private, loopback, link-local or reserved host',
        'Use a public host, or list this host in allowedPrivateHosts if it is deliberately on your network.'];
}

/** Adds OAuth's scheme gate and typed errors around the application's URL policy. No DNS I/O is hidden here. */
export function createOAuthUrlGuard(requiredArgs: OAuthRequiredArgs<OAuthUrlGuardOptions>, optionalArgs: OAuthOptionalArgs<OAuthUrlGuardOptions> = {}): OAuthUrlGuard {
    const options = { ...optionalArgs, assertAllowed: requiredArgs.assertAllowed };
    return {
        assertSafeUrl({ raw, label }) {
            const link = label === 'provider-supplied link';
            const subject = link ? label : `${label}: provider endpoint`;
            const reject = (reason: string, action: string): never => {
                throw new OAuthError({
                    code: 'OAUTH_UNSAFE_ENDPOINT', message: `${subject} ${reason}`,
                    operatorAction: action
                });
            };
            let parsed: URL;
            try {
                parsed = new URL(raw.trim());
            }
            catch {
                return reject('is not a valid absolute URL', 'Check the OAuth endpoints configured for this provider.');
            }
            const refusal = schemeRefusal(parsed, options) ?? targetRefusal(parsed, options);
            if (refusal) return reject(...refusal);
            try {
                // Pass a snapshot so a policy cannot change the URL after validating it.
                options.assertAllowed({ url: new URL(parsed.href), label });
            }
            catch (cause) {
                if (cause instanceof OAuthError)
                    throw cause;
                throw new OAuthError({
                    code: 'OAUTH_UNSAFE_ENDPOINT', message: `${subject} was rejected by the outbound URL policy`,
                    operatorAction: 'Check the application outbound URL policy for this provider.'
                }, {
                    cause
                });
            }
            return parsed;
        },
    };
}
export interface OAuthPublicAddressPolicyOptions {
    /** Exact hostnames or IP literals that may resolve to a non-public address. */
    readonly allowedPrivateHosts?: readonly string[];
    /** Permit a loopback host (localhost or a loopback literal) that resolves to loopback. */
    readonly allowLoopback?: boolean;
}
/** Resolved-address policy for `createDnsPinnedOAuthTransport`: refuses a public name that resolves
 * to a private, loopback, link-local or reserved address, at the connection that would use it. */
export function createOAuthPublicAddressPolicy(
    _requiredArgs: Readonly<Record<string, never>>, options: OAuthPublicAddressPolicyOptions = {},
): OAuthAddressPolicyPort {
    return {
        assertAllowed({ hostname, address }) {
            const kind = classifyAddressLiteral({ address });
            if (kind === 'public' || isListedHost(hostname, options.allowedPrivateHosts)) return;
            // A remote name answering with loopback is refused even when local development is allowed.
            if (options.allowLoopback === true && kind === 'loopback' && isLoopbackHost({ hostname })) return;
            throw new OAuthError({
                code: 'OAUTH_UNSAFE_ENDPOINT',
                message: `OAuth endpoint host '${hostname}' resolves to ${kind ?? 'an unreadable'} address ${address}`,
                operatorAction: 'Use a public host, or list this host in allowedPrivateHosts if it is deliberately on your network.',
            });
        },
    };
}

/** Validate provider-supplied device links before showing them to an operator. */
export function assertSafeUserFacingUrl({ raw, guard }: {
    readonly raw: string;
    readonly guard: OAuthUrlGuard;
}): URL {
    const parsed = guard.assertSafeUrl({
        raw: raw,
        label: 'provider-supplied link'
    });
    if (parsed.username !== '' || parsed.password !== '') {
        throw new OAuthError({
            code: 'OAUTH_UNSAFE_ENDPOINT', message: 'provider-supplied link embeds credentials in the URL',
            operatorAction: "This provider's device-authorization response is malformed — do not open the link."
        });
    }
    return parsed;
}

export async function assertOAuthResponseNotRedirect(
  { response }: { readonly response: Response }, _optionalArgs: Readonly<Record<string, never>> = {},
): Promise<void> {
  // A redirect destination has not passed the address policy. The explicit response check also
  // catches injected fetch implementations that do not enforce redirect: 'error' themselves.
  if ((response.status >= 300 && response.status < 400) || response.type === 'opaqueredirect') {
    await response.body?.cancel().catch(() => undefined);
    throw new OAuthError({ code: 'OAUTH_UNSAFE_ENDPOINT', message: 'refusing to follow an OAuth endpoint redirect',
      operatorAction: 'Configure the final HTTPS endpoint directly.',
    });
  }
}
