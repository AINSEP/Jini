import { isIP, type LookupFunction } from 'node:net';
import type { HttpClientPort, HttpRequest, HttpResponse } from "@jini-ai/core/primitives";
import { OAuthError } from "./errors.js";
import type { OAuthEmptyArgs, OAuthFetch, OAuthHttpPorts } from '@jini-ai/core/contracts/oauth';
import { assertOAuthResponseNotRedirect } from './endpoint-safety.js';

export interface OAuthDnsAddress { readonly address: string; readonly family: number }
// OAuth destinations are supplied by callers or remote metadata. A URL-only precheck can pass a
// public DNS answer and still connect to a rebound private/link-local address. Validate the actual
// connection-time answer and hand that same address to the socket, without another DNS lookup.
export interface OAuthDnsPort {
  resolve(requiredArgs: { hostname: string }, optionalArgs?: { family?: number }): Promise<readonly OAuthDnsAddress[]>;
}
export interface OAuthAddressPolicyPort {
  assertAllowed(requiredArgs: OAuthDnsAddress & { hostname: string }): void;
}
export interface OAuthDispatcherPort {
  readonly dispatcher: NonNullable<RequestInit['dispatcher']>;
  close(requiredArgs: OAuthEmptyArgs): Promise<void>;
}
/** A Node adapter constructs its Undici Agent with this connection-time lookup. */
export interface OAuthDispatcherFactoryPort {
  create(requiredArgs: { lookup: LookupFunction }): OAuthDispatcherPort;
}
export interface DnsPinnedOAuthTransportDeps extends OAuthHttpPorts {
  readonly dns: OAuthDnsPort;
  readonly addressPolicy: OAuthAddressPolicyPort;
  readonly dispatcherFactory: OAuthDispatcherFactoryPort;
}
/** HTTP and shutdown ports owned by one dispatcher instance. */
export interface DnsPinnedOAuthTransport extends OAuthHttpPorts {
  close(requiredArgs: OAuthEmptyArgs): Promise<void>;
}

/** The actual socket lookup validates and returns the same addresses, without a second lookup.
 * Fetch must honor Undici's dispatcher extension. Pooling and shutdown belong to this instance.
 * Request objects retain their method, headers, body and abort signal; init overrides still apply.
 * @complexity Each lookup takes O(n) time and space for n resolved addresses.
 */
export function createDnsPinnedOAuthTransport(requiredArgs: DnsPinnedOAuthTransportDeps): DnsPinnedOAuthTransport {
  const { dns, addressPolicy, dispatcherFactory, guard } = requiredArgs;
  // Node owns this positional ABI; it is not a public library operation.
  const lookup = ((hostname: string, options: { all?: boolean; family?: number } | number,
    callback: (error: Error | null, address?: string | readonly OAuthDnsAddress[], family?: number) => void) => {
    const family = typeof options === 'number' ? options : options.family;
    const all = typeof options === 'object' && options.all === true;
    void dns.resolve({ hostname }, family === undefined ? {} : { family }).then(addresses => {
      if (addresses.length === 0) throw new Error('OAuth DNS lookup returned no addresses');
      // Snapshot before validation so mutable adapter results cannot change the checked address.
      const pinned = addresses.map(address => ({ address: address.address, family: address.family }));
      for (const address of pinned) addressPolicy.assertAllowed({ hostname, ...address });
      return pinned;
    }).then(addresses => {
      if (all) callback(null, addresses);
      else callback(null, addresses[0]!.address, addresses[0]!.family);
    }, error => callback(error instanceof Error ? error : new Error(String(error))));
  }) as unknown as LookupFunction;
  const port = dispatcherFactory.create({ lookup });
  const fetchFn: OAuthFetch = async ({ url }, init = {}) => {
    const raw = url instanceof Request ? url.url : String(url);
    const endpoint = guard.assertSafeUrl({ raw, label: 'OAuth outbound endpoint' });
    // Node skips lookup for IP literals. Check the exact dialed address here as well,
    // stripping URL brackets because net.isIP expects an unbracketed IPv6 address.
    const hostname = endpoint.hostname.replace(/^\[|\]$/g, '');
    const family = isIP(hostname);
    if (family !== 0) addressPolicy.assertAllowed({ hostname, address: hostname, family });
    const requestInit: RequestInit = { ...init, redirect: 'error', dispatcher: port.dispatcher };
    const requestUrl = url instanceof Request ? new Request(endpoint.href, url) : endpoint.href;
    const response = await requiredArgs.fetchFn({ url: requestUrl }, requestInit);
    await assertOAuthResponseNotRedirect({ response });
    return response;
  };
  return { guard, fetchFn, close: args => port.close(args) };
}

/** Bind OAuth to a host HttpClientPort that pins its connection-time address. */
export function createDnsPinnedOAuthHttpPorts({ http, guard }: {
  readonly http: HttpClientPort;
  readonly guard: OAuthHttpPorts['guard'];
}): OAuthHttpPorts {
  return {
    guard,
    async fetchFn({ url }, init = {}) {
      const request = toOAuthHttpRequest({ url, init });
      const response = await http.send({ request }, { redirect: 'error' });
      return toOAuthResponse(response);
    },
  };
}

function toOAuthHttpRequest({ url, init }: {
  url: Parameters<OAuthFetch>[0]['url'];
  init: RequestInit;
}): HttpRequest {
  const method = init.method ?? 'GET';
  // The OAuth protocol sends only GET and POST with serialized form or JSON bodies.
  if (method !== 'GET' && method !== 'POST') throw new TypeError('unsupported OAuth request method');
  const { body, signal } = init;
  // Reject unsupported input before a credential-bearing body can be dropped.
  if (body !== undefined && typeof body !== 'string') throw new TypeError('OAuth request body must be a string');
  if (url instanceof Request) throw new TypeError('OAuth URL must be an explicit URL');
  return {
    url: String(url), method, headers: Object.fromEntries(new Headers(init.headers)),
    idleTimeoutMs: 15_000, maxResponseBytes: 64 * 1024,
    ...(body === undefined ? {} : { body }),
    ...(signal == null ? {} : { signal }),
  };
}

async function toOAuthResponse(response: HttpResponse): Promise<Response> {
  // A clipped token or metadata body is invalid even when its prefix parses.
  if (response.bodyTruncated) throw new OAuthError({
    code: 'OAUTH_MALFORMED_RESPONSE',
    message: 'the OAuth response exceeded the outbound response limit',
    operatorAction: "This provider's OAuth endpoint returned an oversized response.",
  });
  const body = [204, 205, 304].includes(response.status) ? null : response.bodyText;
  const result = new Response(body, { status: response.status, headers: { ...response.headers } });
  await assertOAuthResponseNotRedirect({ response: result });
  return result;
}
