import { isIP } from 'node:net';
import { isDeployedApiHostname, classifyAddressLiteral } from '@jini-ai/core/net';
import { orFallback } from '@jini-ai/core/errors/idioms';
import type { DnsLookupFn, DnsLookupAddress } from '@jini-ai/core/contracts/agents';
import { validateBaseUrlResolved } from './connection-guard.js';
import { BrokerRefusal } from './model-broker-errors.js';
import type { Lifetime } from './model-broker-lifetime.js';
import type { BrokerRequest, ModelBinding, ModelBrokerPorts, NativeModelProtocol } from './model-broker-types.js';
import { nativeWire } from './model-broker-wire.js';
import { googleModelPathSegment } from './google.js';

const GOOGLE_SUFFIX = /^\/v1beta\/models\/[^/]+:streamGenerateContent$/;

export function routeProtocol({ request, route }: BrokerRequest): NativeModelProtocol {
  if (route.providerId.length === 0 || route.providerId.length > 256 || route.suffix.length > 1024) {
    throw new BrokerRefusal({ reason: 'route' });
  }
  const url = new URL(request.url);
  const path = `/${encodeURIComponent(route.providerId)}${route.suffix}`;
  if (request.method !== 'POST' || !url.pathname.endsWith(path)) throw new BrokerRefusal({ reason: 'route' });
  const protocol = identifySuffix(route.suffix);
  if (url.search && !(protocol === 'google' && url.search === '?alt=sse')) throw new BrokerRefusal({ reason: 'query' });
  return protocol;
}

function identifySuffix(suffix: string): NativeModelProtocol {
  if (suffix === nativeWire.anthropic.nativeSuffix) return 'anthropic';
  // Accept clients configured with or without the API version in their mount base.
  if (suffix === nativeWire.openai.nativeSuffix || suffix === '/v1' + nativeWire.openai.nativeSuffix) return 'openai';
  if (GOOGLE_SUFFIX.test(suffix)) return 'google';
  throw new BrokerRefusal({ reason: 'route' });
}

function usableGrant(binding: ModelBinding | null, now: number): binding is ModelBinding {
  if (!binding || !binding.scope || !binding.grantId || !binding.model) return false;
  if (binding.model.length > 256 || !Number.isFinite(binding.expiresAt) || binding.expiresAt <= now) return false;
  return Number.isSafeInteger(binding.maxOutputTokens) && binding.maxOutputTokens > 0;
}

function boundRoute({ input, binding, protocol }: { input: BrokerRequest; binding: ModelBinding; protocol: NativeModelProtocol }): boolean {
  if (binding.providerId !== input.route.providerId || binding.protocol !== protocol) return false;
  if (protocol !== 'google') return true;
  const expected = nativeWire.google.nativeSuffix.replace('{model}', googleModelPathSegment({ model: binding.model }));
  return input.route.suffix === expected;
}

function ledgerPricing(binding: ModelBinding): ModelBinding['pricing'] {
  const rates = binding.pricing;
  if (!rates) return null;
  const { inputUsdPerMTok, outputUsdPerMTok, cachedInputUsdPerMTok, cacheWriteUsdPerMTok } = rates;
  // Copy the rate values just once. A catalog refresh cannot reprice an admitted request.
  return Object.freeze({
    ...(inputUsdPerMTok !== undefined ? { inputUsdPerMTok } : {}),
    ...(outputUsdPerMTok !== undefined ? { outputUsdPerMTok } : {}),
    ...(cachedInputUsdPerMTok !== undefined ? { cachedInputUsdPerMTok } : {}),
    ...(cacheWriteUsdPerMTok !== undefined ? { cacheWriteUsdPerMTok: Object.freeze({ ...cacheWriteUsdPerMTok }) } : {}),
  });
}

export interface GrantInput {
  readonly input: BrokerRequest;
  readonly ports: ModelBrokerPorts;
  readonly lifetime: Lifetime;
  readonly now: () => number;
}

async function authorize({ input, ports, lifetime }: GrantInput): Promise<ModelBinding | null> {
  try {
    return await lifetime.run(() => ports.authorize({ ...input, signal: lifetime.signal }));
  } catch (error) {
    lifetime.signal.throwIfAborted();
    throw new BrokerRefusal({ reason: 'denied' }, { cause: error });
  }
}

export async function admitGrant({ grant, protocol }: { grant: GrantInput; protocol: NativeModelProtocol }): Promise<ModelBinding> {
  const binding = await authorize(grant);
  if (!usableGrant(binding, grant.now())) throw new BrokerRefusal({ reason: 'denied' });
  if (!boundRoute({ input: grant.input, binding, protocol })) throw new BrokerRefusal({ reason: 'denied' });
  const snapshot = Object.freeze({ ...binding, pricing: ledgerPricing(binding) });
  grant.lifetime.expireIn(snapshot.expiresAt - grant.now());
  return snapshot;
}

const GRANT_KEYS = ['scope', 'grantId', 'providerId', 'model', 'protocol', 'origin', 'endpoint', 'requireUsageEvidence', 'maxOutputTokens', 'expiresAt'] as const;

export async function recheckGrant({ grant, snapshot }: { grant: GrantInput; snapshot: ModelBinding }): Promise<void> {
  const current = await authorize(grant);
  if (!usableGrant(current, grant.now()) || !GRANT_KEYS.every(key => current[key] === snapshot[key])) {
    throw new BrokerRefusal({ reason: 'denied' });
  }
}

function trustedOrigin(origin: string): URL {
  if (!URL.canParse(origin)) throw new BrokerRefusal({ reason: 'endpoint' });
  const url = new URL(origin);
  // An origin is not a customizable provider base path or a place to carry credentials.
  if (url.protocol !== 'https:' || url.origin !== origin.replace(/\/$/, '')) throw new BrokerRefusal({ reason: 'endpoint' });
  const hostname = url.hostname.replace(/\.$/, '');
  if (!isDeployedApiHostname({ hostname })) throw new BrokerRefusal({ reason: 'endpoint' });
  return url;
}

function validateDeclaredEndpoint(endpoint: string | undefined, origin: URL): void {
  // The default native path remains in effect unless the authorizing host declares an endpoint.
  if (endpoint === undefined) return;
  if (!URL.canParse(endpoint)) throw new BrokerRefusal({ reason: 'endpoint' });
  const url = new URL(endpoint);
  // Keep DNS pinning and credential delivery on the exact same admitted origin.
  if (url.origin !== origin.origin || url.username || url.password || url.hash) {
    throw new BrokerRefusal({ reason: 'endpoint' });
  }
}

export async function pinOrigin({ binding, lookup, lifetime }: {
  binding: ModelBinding; lookup: DnsLookupFn; lifetime: Lifetime;
}): Promise<DnsLookupAddress | undefined> {
  const originUrl = trustedOrigin(binding.origin);
  validateDeclaredEndpoint(binding.endpoint, originUrl);
  const { origin } = originUrl;
  const result = await lifetime.run(() => validateBaseUrlResolved({ baseUrl: origin, lookup: async input => {
    const addresses = await lookup(input);
    // The shared BYOK guard allows loopback. Hosted credentials require every DNS answer public.
    return addresses.every(({ address, family }) => isIP(address) === family && classifyAddressLiteral({ address }) === 'public')
      ? addresses : [];
  } }));
  if (!result.parsed || result.error) throw new BrokerRefusal({ reason: 'endpoint' });
  return result.pinnedAddress;
}

function checkBodyHeaders({ request, maxBytes }: { request: Request; maxBytes: number }): void {
  const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  const encoding = request.headers.get('content-encoding')?.trim().toLowerCase();
  if (type !== 'application/json' || (encoding !== undefined && encoding !== 'identity')) {
    throw new BrokerRefusal({ reason: 'media' });
  }
  if (Number(request.headers.get('content-length')) > maxBytes) throw new BrokerRefusal({ reason: 'requestSize' });
}

export async function readBoundedRequest({ request, maxBytes, lifetime }: {
  request: Request; maxBytes: number; lifetime: Lifetime;
}): Promise<unknown> {
  checkBodyHeaders({ request, maxBytes });
  if (!request.body) throw new BrokerRefusal({ reason: 'request' });
  const reader = request.body.getReader();
  try {
    return JSON.parse(await readText({ reader, lifetime, maxBytes })) as unknown;
  } catch (error) {
    // Cancellation is best effort. A broken upload source must not hold up the refusal.
    void orFallback({ work: () => reader.cancel(), fallback: undefined, step: 'cancel-model-upload' });
    if (error instanceof BrokerRefusal) throw error;
    throw new BrokerRefusal({ reason: 'request' }, { cause: error });
  } finally {
    reader.releaseLock();
  }
}

async function readText({ reader, lifetime, maxBytes }: {
  reader: ReadableStreamDefaultReader<Uint8Array>; lifetime: Lifetime; maxBytes: number;
}): Promise<string> {
  let total = 0;
  const chunks: string[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (;;) {
    const { done, value } = await lifetime.run(() => reader.read());
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) throw new BrokerRefusal({ reason: 'requestSize' });
    chunks.push(decoder.decode(value, { stream: true }));
  }
  chunks.push(decoder.decode());
  return chunks.join('');
}
