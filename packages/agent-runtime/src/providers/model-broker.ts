import { randomUUID } from 'node:crypto';
import { defaultDnsLookup, isolatedPinnedFetch } from './connection-guard.js';
import { admitGrant, pinOrigin, readBoundedRequest, recheckGrant, routeProtocol, type GrantInput } from './model-broker-admission.js';
import { BrokerRefusal, brokerErrorResponse, publicRefusal } from './model-broker-errors.js';
import { createLifetime } from './model-broker-lifetime.js';
import { brokerStream } from './model-broker-stream.js';
import { estimateMicros } from './model-broker-usage.js';
import { nativeWire } from './model-broker-wire.js';
import type {
  BrokerLimits, BrokerOptions, BrokerRequest, BrokerTransport, BrokerUpstream, ModelBinding, ModelBrokerPorts,
  ModelLedgerRow, NativeModelProtocol, ProviderWire, TokenEvidence,
} from './model-broker-types.js';
import { withSafeToolRoots } from '@jini-ai/core/provider-tool-schema';

export type { NativeModelProtocol, ProviderWire, ModelBrokerPorts, ModelBinding, ModelPricing, ModelLedgerRow } from './model-broker-types.js';
export { parseModelBrokerRequest, type ParsedModelBrokerRequest } from './model-broker-validate.js';
export const providerWire: Readonly<Record<NativeModelProtocol, ProviderWire>> = Object.freeze(nativeWire);

const defaultLimits: BrokerLimits = {
  maxRequestBytes: 8 * 1024 * 1024, maxFrameChars: 256 * 1024, maxStreamBytes: 32 * 1024 * 1024,
  deadlineMs: 30 * 60_000, idleTimeoutMs: 30_000,
  // Poll often enough to stop revoked streams promptly without a grant lookup every second per stream.
  revocationCheckMs: 5000,
};

type Runtime = Required<BrokerOptions>;

function compose(options: BrokerOptions): Runtime {
  const limits: Runtime = {
    ...defaultLimits, now: Date.now, newRequestId: randomUUID, lookup: defaultDnsLookup,
    ...options, transport: options.transport ?? (input => isolatedPinnedFetch(input, {
      idleTimeoutMs: options.idleTimeoutMs ?? defaultLimits.idleTimeoutMs,
    })),
  };
  for (const key of Object.keys(defaultLimits) as Array<keyof BrokerLimits>) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 1 || limits[key] > 2_147_483_647) {
      throw new RangeError('Model broker limits must be positive integers within the Node timer range');
    }
  }
  return limits;
}

type Intent = Extract<ModelLedgerRow, { kind: 'intent' }>;

function createIntent({ binding, runtime }: { binding: ModelBinding; runtime: Runtime }): Intent {
  const { scope, grantId, providerId, protocol, model, pricing } = binding;
  return { kind: 'intent', scope, grantId, providerId, protocol, model, pricing,
    requestId: runtime.newRequestId(), at: runtime.now() };
}

async function appendRow({ grant, row }: { grant: GrantInput; row: ModelLedgerRow }): Promise<void> {
  const reason = row.kind === 'intent' ? 'intent' : 'completion';
  let result: 'appended' | 'duplicate';
  try {
    result = await grant.lifetime.run(() => grant.ports.ledger.append({ row: Object.freeze(row), signal: grant.lifetime.signal }));
  } catch (error) {
    grant.lifetime.signal.throwIfAborted();
    throw new BrokerRefusal({ reason }, { cause: error });
  }
  if (result === 'appended') return;
  // The host owns cross-process uniqueness. Even a duplicate intent must not re-dispatch.
  throw new BrokerRefusal({ reason: result === 'duplicate' && reason === 'intent' ? 'duplicate' : reason });
}

async function resolveKey({ grant, binding }: { grant: GrantInput; binding: ModelBinding }): Promise<string> {
  let secret: string | null;
  try {
    secret = await grant.lifetime.run(() => grant.ports.resolveKey({ binding, signal: grant.lifetime.signal }));
  } catch (error) {
    grant.lifetime.signal.throwIfAborted();
    throw new BrokerRefusal({ reason: 'key' }, { cause: error });
  }
  if (typeof secret !== 'string' || !/^[!-~]{1,8192}$/.test(secret)) throw new BrokerRefusal({ reason: 'key' });
  return secret;
}

function isEventStream(upstream: BrokerUpstream): upstream is BrokerUpstream & { body: AsyncIterable<Uint8Array> } {
  const mediaType = upstream.contentType?.split(';')[0]?.trim().toLowerCase();
  return upstream.ok && upstream.status === 200 && upstream.body !== null && mediaType === 'text/event-stream';
}

function completeRow({ grant, intent, usage }: { grant: GrantInput; intent: Intent; usage: TokenEvidence }): Promise<void> {
  const { scope, grantId, providerId, protocol, model, requestId } = intent;
  return appendRow({ grant, row: {
    kind: 'completion', scope, grantId, providerId, protocol, model, requestId, at: grant.now(),
    usage: Object.freeze(usage), costUsdMicros: estimateMicros({ usage, pricing: intent.pricing }),
  } });
}

function redactionSecrets({ request, upstreamKey }: { request: Request; upstreamKey: string }): string[] {
  const values = [upstreamKey];
  for (const wire of Object.values(providerWire)) {
    const header = request.headers.get(wire.credentialHeader)?.trim();
    if (header) values.push(header.replace(/^Bearer\s+/i, ''));
  }
  // A normal JSON escape can appear in the native data while the header carried literal bytes.
  return [...new Set(values.filter(Boolean).flatMap(value => [value, JSON.stringify(value).slice(1, -1)]))];
}

interface DispatchInput {
  grant: GrantInput; runtime: Runtime; binding: ModelBinding; protocol: NativeModelProtocol; body: unknown;
}

/** A client's own tool list is forwarded, so one union-rooted tool must not fail the whole request. */
function outboundBody({ protocol, body }: { protocol: NativeModelProtocol; body: unknown }): unknown {
  const { tools } = body as { tools?: unknown };
  return tools === undefined ? body : { ...(body as object), tools: withSafeToolRoots({ protocol, tools }) };
}

async function dispatch({ grant, runtime, binding, protocol, body }: DispatchInput): Promise<Response> {
  const wire = providerWire[protocol];
  const pinnedAddress = await pinOrigin({ binding, lookup: runtime.lookup, lifetime: grant.lifetime });
  const secret = await resolveKey({ grant, binding });
  const outbound = wire.outbound({ binding, apiKey: secret });
  const request: Parameters<BrokerTransport>[0] = {
    url: outbound.url, pinnedAddress, init: {
      method: 'POST', redirect: 'error', signal: grant.lifetime.signal, body: JSON.stringify(outboundBody({ protocol, body })),
      headers: { ...outbound.headers, 'content-type': 'application/json', accept: 'text/event-stream' },
    },
  };
  const intent = createIntent({ binding, runtime });
  await appendRow({ grant, row: intent });
  const check = (): Promise<void> => recheckGrant({ grant, snapshot: binding });
  await check();
  grant.lifetime.monitor(check, runtime.revocationCheckMs);
  const upstream = await grant.lifetime.run(() => runtime.transport(request));
  if (!isEventStream(upstream)) throw new BrokerRefusal({ reason: 'transport' });
  return new Response(brokerStream({
    body: upstream.body, lifetime: grant.lifetime, limits: runtime, wire, requireUsageEvidence: binding.requireUsageEvidence,
    secrets: redactionSecrets({ request: grant.input.request, upstreamKey: secret }),
    complete: usage => completeRow({ grant, intent, usage }),
  }), {
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

async function handle({ input, runtime, ports }: { input: BrokerRequest; runtime: Runtime; ports: ModelBrokerPorts }): Promise<Response> {
  const lifetime = createLifetime({ client: input.request.signal, deadlineMs: runtime.deadlineMs });
  const grant: GrantInput = { input, ports, lifetime, now: runtime.now };
  try {
    const protocol = routeProtocol(input);
    const binding = await admitGrant({ grant, protocol });
    const body = await readBoundedRequest({ request: input.request, maxBytes: runtime.maxRequestBytes, lifetime });
    const wire = providerWire[protocol];
    if (!wire.validate({ body, binding })) throw new BrokerRefusal({ reason: 'request' });
    return await dispatch({ grant, runtime, binding, protocol, body });
  } catch (error) {
    const safe = publicRefusal({ error, fallback: 'transport' });
    lifetime.abort(safe);
    return brokerErrorResponse({ error: safe });
  }
}

/** Composes a server-held credential boundary without mounting a route or choosing storage. */
export function createModelBroker(ports: ModelBrokerPorts, limits: BrokerOptions = {}): {
  handle(input: BrokerRequest): Promise<Response>;
} {
  const runtime = compose(limits);
  return { handle: input => handle({ input, runtime, ports }) };
}
