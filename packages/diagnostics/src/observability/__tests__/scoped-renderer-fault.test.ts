import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDurableIncidentFileSink } from '../../log-file.js';
import { expect, it } from 'vitest';
import { createRendererFaultRelay, handleRendererFaultV1, type RendererFaultHandlerPorts } from '../renderer-fault.js';

const traceId = 'a'.repeat(32);
const spanId = 'b'.repeat(16);
const hint = `00-${traceId}-${spanId}-01`;
const fault = { type: 'error' as const, route: '/settings' };
const receipt = { ingressId: 'ingress-1', errorId: 'error-1' };

function request() {
  return new Request('http://localhost/faults', { method: 'POST', headers: { traceparent: hint }, body: JSON.stringify(fault) });
}

it('takes the per-operation renderer context and omits it when the operation has no hint', async () => {
  const sent: unknown[] = [];
  const relay = createRendererFaultRelay({
    currentTraceparent: () => hint,
    async send(fault, options) { sent.push({ fault, options }); return receipt; },
  });
  const operationHint = hint.replace(traceId, 'c'.repeat(32));
  expect(await relay.report(fault, undefined, { traceparent: operationHint })).toEqual(receipt);
  await relay.report(fault, undefined, {});
  expect(sent).toEqual([{ fault, options: { traceparent: operationHint } }, { fault, options: {} }]);
});

it('resolves parents only within the admitted owner and window', async () => {
  const recorded: unknown[] = [];
  for (const [ownerId, windowId] of [['owner', 'live'], ['owner', 'other'], ['other', 'live'], ['', '']] as const) {
    const response = await handleRendererFaultV1(request(), {
      admit: () => ownerId && windowId ? { ownerId, windowId } : false,
      bindScope: scope => ({
        isAllowedRoute: route => route === fault.route,
        isLiveParent: parent => scope.ownerId === 'owner' && scope.windowId === 'live' && parent.spanId === spanId,
        async record(input) { recorded.push(input); return { ...receipt, ingressId: String(recorded.length) }; },
      }),
    });
    expect(response.status).toBe(ownerId ? 202 : 403);
    if (ownerId) expect(await response.json()).toEqual({ ...receipt, ingressId: String(recorded.length) });
  }
  expect(recorded).toEqual([
    { route: fault.route, remoteParent: { traceId, spanId } },
    { route: fault.route, untrustedLink: { traceId, spanId } },
    { route: fault.route, untrustedLink: { traceId, spanId } },
  ]);
});

it.each([true, false])('settles the response after the incident write (success: %s)', async succeeds => {
  let finish!: () => void;
  let started!: () => void;
  const startedWriting = new Promise<void>(resolve => { started = resolve; });
  const write = new Promise<void>(resolve => { finish = resolve; });
  const ports: RendererFaultHandlerPorts = {
    admit: () => ({ ownerId: 'owner', windowId: 'window' }),
    bindScope: () => ({
      isAllowedRoute: () => true,
      async record() {
        started();
        await write;
        if (!succeeds) throw new Error('storage failed');
        return receipt;
      },
    }),
  };
  let answered = false;
  const pending = handleRendererFaultV1(request(), ports).then(response => { answered = true; return response; });
  await startedWriting;
  expect(answered).toBe(false);
  finish();
  const response = await pending;
  expect(response.status).toBe(succeeds ? 202 : 500);
  expect(await response.text()).toBe(succeeds ? JSON.stringify(receipt) : '');
});

it('returns the same IDs written by the incident sink and omits the receipt on a real filesystem failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'incident-ingress-'));
  try {
    const filePath = join(root, 'nested', 'incidents.jsonl');
    const blocked = join(root, 'blocked');
    await writeFile(blocked, 'not a directory');
    for (const target of [filePath, join(blocked, 'incidents.jsonl')]) {
      const sink = createDurableIncidentFileSink({ filePath: target });
      const response = await handleRendererFaultV1(request(), {
        admit: () => ({ ownerId: 'owner', windowId: 'live' }),
        bindScope: () => ({
          isAllowedRoute: () => true,
          isLiveParent: () => true,
          async record({ remoteParent }) {
            await sink.write({
              entry: { seq: 1, at: '2026-12-19T00:00:00Z', level: 'error', source: 'renderer', message: 'Renderer fault' },
              metadata: { ...receipt, ...remoteParent },
            });
            return receipt;
          },
        }),
      });
      if (target === filePath) {
        expect(response.status).toBe(202);
        expect(await response.json()).toEqual(receipt);
        expect(JSON.parse(await readFile(filePath, 'utf8'))).toMatchObject({ ...receipt, traceId, spanId });
      } else {
        expect(response.status).toBe(500);
        expect(await response.text()).toBe('');
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
