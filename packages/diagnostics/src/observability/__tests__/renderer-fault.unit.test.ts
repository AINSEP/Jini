import { expect, it } from 'vitest';
import { createRendererFaultRelay, handleRendererFaultV1 } from '../renderer-fault.js';

const url = 'https://app.example/observability/v1/renderer-fault';
const traceId = '1'.repeat(32);
const spanId = '2'.repeat(16);
const liveParent = `00-${traceId}-${spanId}-01`;
const otherParent = `00-${'3'.repeat(32)}-${spanId}-01`;
const fault = { type: 'error', route: '/items/:id' } as const;

it('acknowledges only admitted faults and joins only the live owner-window trace', async () => {
  const incidents: unknown[] = [];
  let origin = new URL(url).origin;
  let parent: string | undefined = liveParent;
  const relay = createRendererFaultRelay({
    currentTraceparent: () => parent,
    async send(payload, { traceparent, signal }) {
      const response = await handleRendererFaultV1(new Request(url, {
        method: 'POST', body: JSON.stringify(payload), signal: signal ?? null,
        headers: { origin, ...(traceparent && { traceparent }) },
      }), {
        admit: request => request.headers.get('origin') === new URL(url).origin,
        isAllowedRoute: route => route === fault.route,
        isLiveParent: hint => hint.traceId === traceId && hint.spanId === spanId,
        async record({ route, remoteParent, untrustedLink }) {
          const sequence = incidents.length + 1;
          const receipt = { ingressId: `request-${sequence}`, errorId: `incident-${sequence}` };
          incidents.push({ ...receipt, route, trace: remoteParent?.traceId ?? `new-trace-${sequence}`, ...(untrustedLink && { untrustedLink }) });
          return receipt;
        },
      });
      if (origin !== new URL(url).origin) {
        expect(response.status).toBe(403);
        expect(await response.text()).toBe('');
        return undefined;
      }
      expect(response.status).toBe(202);
      return response.json();
    },
  });
  expect(await relay.report(fault)).toEqual({ ingressId: 'request-1', errorId: 'incident-1' });
  parent = otherParent;
  expect(await relay.report(fault)).toEqual({ ingressId: 'request-2', errorId: 'incident-2' });
  origin = 'https://unrelated.example';
  expect(await relay.report(fault)).toBeUndefined();
  expect(incidents).toEqual([
    { ingressId: 'request-1', errorId: 'incident-1', route: fault.route, trace: traceId },
    { ingressId: 'request-2', errorId: 'incident-2', route: fault.route, trace: 'new-trace-2', untrustedLink: { traceId: '3'.repeat(32), spanId } },
  ]);
});

it('ignores repeated hints, rejects extra payload fields and issues no receipt on storage failure', async () => {
  let attempts = 0;
  const ports = {
    admit: () => true,
    isAllowedRoute: () => true,
    isLiveParent: () => { throw new Error('repeated hints must not reach the binding check'); },
    async record() {
      attempts++;
      throw new Error('storage unavailable');
    },
  };
  const request = (body: unknown) => new Request(url, {
    method: 'POST', body: JSON.stringify(body), headers: [['traceparent', liveParent], ['traceparent', liveParent]],
  });
  expect((await handleRendererFaultV1(request({ ...fault, stack: 'secret' }), ports)).status).toBe(400);
  const failure = await handleRendererFaultV1(request(fault), ports);
  expect(failure.status).toBe(500);
  expect(await failure.text()).toBe('');
  expect(attempts).toBe(1);
});
