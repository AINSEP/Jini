import type { TraceIds } from '@jini-ai/core/contracts/observability';

export type RendererFault = { type: 'error'; route: string };
export type IngressReceipt = { ingressId: string; errorId: string };

function parentIds(value: unknown): TraceIds | undefined {
  // A joined or repeated header, and any unsupported version, fails the exact single-header shape.
  if (typeof value !== 'string' || value.length !== 55) return undefined;
  const match = /^00-([a-f0-9]{32})-([a-f0-9]{16})-[a-f0-9]{2}$/.exec(value);
  if (!match) return undefined;
  const [, traceId, spanId] = match;
  // Zero identifiers are invalid under W3C Trace Context.
  if (traceId === '0'.repeat(32) || spanId === '0'.repeat(16)) return undefined;
  return { traceId: traceId!, spanId: spanId! };
}

export function createRendererFaultRelay(options: {
  send(fault: RendererFault, options: { traceparent?: string; signal?: AbortSignal }): Promise<IngressReceipt | undefined>;
  currentTraceparent(): string | undefined;
}): { report(fault: RendererFault, signal?: AbortSignal): Promise<IngressReceipt | undefined> } {
  return {
    async report({ type, route }, signal) {
      signal?.throwIfAborted();
      const hint = options.currentTraceparent();
      const traceparent = parentIds(hint) ? hint : undefined;
      return options.send({ type, route }, { ...(traceparent && { traceparent }), ...(signal && { signal }) });
    },
  };
}

export class InvalidRendererFaultError extends Error {
  constructor() {
    super('Invalid renderer fault');
    this.name = 'InvalidRendererFaultError';
  }
}

function isRendererFault(value: unknown): value is RendererFault {
  // Reject extra fields even when they would be discarded by projection.
  if (typeof value !== 'object' || value === null || Object.keys(value).length !== 2) return false;
  const fault = value as Record<string, unknown>;
  return Object.hasOwn(fault, 'type') && Object.hasOwn(fault, 'route') &&
    fault['type'] === 'error' && typeof fault['route'] === 'string';
}

export interface RendererFaultIngressPorts {
  isAllowedRoute(route: string): boolean;
  /** Match an active server-side binding for the admitted owner and window. */
  isLiveParent?(hint: TraceIds): boolean;
  /** Owns the server scope and IDs. Resolve after the incident is stored. */
  record(input: { route: string; remoteParent?: TraceIds; untrustedLink?: TraceIds }): Promise<IngressReceipt>;
}

/** Invoke after owner admission and rate limiting. An unmatched hint does not select a parent. */
export async function acceptRendererFault(
  input: { fault: unknown; traceparent?: string },
  ports: RendererFaultIngressPorts,
): Promise<IngressReceipt> {
  const { fault } = input;
  if (!isRendererFault(fault) || !ports.isAllowedRoute(fault.route)) throw new InvalidRendererFaultError();
  const hint = parentIds(input.traceparent);
  const correlation = correlateHint(hint, ports.isLiveParent);
  const { ingressId, errorId } = await ports.record({ route: fault.route, ...correlation });
  return { ingressId, errorId };
}

function correlateHint(hint: TraceIds | undefined, isLiveParent?: RendererFaultIngressPorts['isLiveParent']) {
  if (!hint) return {};
  // A syntactically valid but unbound hint remains a link and cannot select the server trace.
  return isLiveParent?.(hint) ? { remoteParent: hint } : { untrustedLink: hint };
}

/** Mount on an opt-in versioned POST route alongside the host's legacy endpoint. */
export async function handleRendererFaultV1(
  request: Request,
  ports: RendererFaultIngressPorts & { admit(request: Request): boolean | Promise<boolean> },
): Promise<Response> {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  // Do not inspect the tracing hint or fault until the host admits and rate-limits this request.
  if (!await ports.admit(request)) return new Response(null, { status: 403 });
  const fault = await readFaultBody(request);
  try {
    const traceparent = request.headers.get('traceparent');
    const receipt = await acceptRendererFault({ fault, ...(traceparent !== null && { traceparent }) }, ports);
    return Response.json(receipt, { status: 202, headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return new Response(null, { status: error instanceof InvalidRendererFaultError ? 400 : 500 });
  }
}

async function readFaultBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) return undefined;
  const bytes = new Uint8Array(4096);
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)));
      // Ignore oversized payloads without buffering the remaining request.
      if (chunk.value.length > bytes.length - size) {
        await reader.cancel();
        return undefined;
      }
      bytes.set(chunk.value, size);
      size += chunk.value.length;
    }
  } catch {
    return undefined;
  } finally {
    reader.releaseLock();
  }
}
