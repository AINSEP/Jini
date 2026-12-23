import { describe, expect, test, vi } from 'vitest';
import type { SurfaceEmission, SurfaceExchangeStore } from '@jini-ai/core';
import { A2UI_DISPLAY_ONLY_PROPERTY, createA2uiInterpreter, createLabCatalog, parseAgentToRendererMessage } from '@jini-ai/protocol/a2ui';
import { createRenderUiToolRegistrations, renderA2uiSurface } from '../render-surface.js';

// The host supplies the protocol collaborators; the helpers never import them.
const protocol = { parseAgentMessage: parseAgentToRendererMessage };
const renderProtocol = { ...protocol, catalog: createLabCatalog({}), displayOnlyProperty: A2UI_DISPLAY_ONLY_PROPERTY };

/** Minimal exchange double: records emissions, answers `receive` with a scripted message or never. */
function exchangesWith(answer?: unknown): { exchanges: SurfaceExchangeStore; closed: () => number } {
  let closed = 0;
  const exchange = {
    id: 'surface-1',
    receive: () => answer === undefined ? new Promise(() => undefined) : Promise.resolve(answer),
    close: () => { closed += 1; },
  };
  return { exchanges: { open: () => exchange } as unknown as SurfaceExchangeStore, closed: () => closed };
}

const tree = [{ id: 'root', component: 'Text', text: 'hi' }];

describe('renderA2uiSurface', () => {
  test('silence within the grace period is unconfirmed, not rendered; the surface is display-only and the exchange closes', async () => {
    const emitted: SurfaceEmission[] = [];
    const { exchanges, closed } = exchangesWith();
    const outcome = await renderA2uiSurface({ exchanges, emitSurface: async (emission) => { emitted.push(emission); }, toolId: 't', principalId: 'p', components: tree, ...renderProtocol }, { rejectionGraceMs: 5 });
    expect(outcome).toStrictEqual({ delivered: true, renderStatus: 'unconfirmed' });
    expect(emitted).toHaveLength(2);
    expect(JSON.stringify(emitted[0])).toContain('createSurface');
    expect(JSON.stringify(emitted[0])).toContain('"renderReceipt":true');
    expect(closed()).toBe(1);
  });

  test('a relayed renderer error is reported with its message, or a generic detail', async () => {
    const withMessage = exchangesWith({ status: 'received', params: { message: { error: { message: 'missing prop' } } } });
    await expect(renderA2uiSurface({ exchanges: withMessage.exchanges, emitSurface: async () => undefined, toolId: 't', principalId: 'p', components: tree, ...renderProtocol }))
      .resolves.toEqual({ rendered: false, renderStatus: 'failed', reason: 'rejected-by-renderer', detail: 'missing prop' });
    const bare = exchangesWith({ status: 'received', params: { message: { error: {} } } });
    await expect(renderA2uiSurface({ exchanges: bare.exchanges, emitSurface: async () => undefined, toolId: 't', principalId: 'p', components: tree, ...renderProtocol }))
      .resolves.toEqual({ rendered: false, renderStatus: 'failed', reason: 'rejected-by-renderer', detail: 'The browser rejected this surface.' });
  });

  test('bounds renderer diagnostics and keeps only short identifier codes', async () => {
    const render = (message: unknown) => renderA2uiSurface({
      exchanges: exchangesWith({ status: 'received', params: { message } }).exchanges,
      emitSurface: async () => undefined, toolId: 't', principalId: 'p', components: tree, ...renderProtocol,
    });
    await expect(render({ error: { code: 'VALIDATION_FAILED' } })).resolves.toMatchObject({ code: 'VALIDATION_FAILED' });
    for (const code of ['not an identifier', 'ERROR\n', 'A'.repeat(65)]) {
      await expect(render({ error: { code } })).resolves.not.toHaveProperty('code');
    }
    const reason = `\u001b[31mUnable to draw ${'word '.repeat(500)}`;
    const receipt = await render({ action: { name: 'jini.surfaceMounted', context: { renderStatus: 'table', reason } } });
    expect(receipt).toMatchObject({ renderStatus: 'table', detail: expect.stringContaining('[truncated]') });
    if (receipt.renderStatus !== 'table') throw new Error('Expected table receipt');
    expect(receipt.detail).toHaveLength(2000);
    expect(receipt.detail).not.toContain('\u001b');
  });

  test('only a receipt confirms a draw: a click is ignored, then the first receipt wins', async () => {
    const answers = [
      { action: { name: 'go' } },
      { action: { name: 'jini.surfaceMounted', context: { renderStatus: 'table', reason: 'no provider' } } },
      { action: { name: 'jini.surfaceMounted', context: { renderStatus: 'drawn' } } },
    ].map((message) => ({ status: 'received', params: { message } }));
    const exchange = { id: 'surface-1', close: () => undefined,
      receive: () => answers.length > 0 ? Promise.resolve(answers.shift()) : new Promise(() => undefined) };
    await expect(renderA2uiSurface({ exchanges: { open: () => exchange } as unknown as SurfaceExchangeStore, emitSurface: async () => undefined, toolId: 't', principalId: 'p', components: tree, ...renderProtocol }))
      .resolves.toStrictEqual({ rendered: true, renderStatus: 'table', detail: 'no provider' });
  });

  test('a surface may not declare the receipt action, and a schema-invalid tree still closes', async () => {
    const forged = [{ id: 'root', component: 'Button', child: 'l', action: { event: { name: 'jini.surfaceMounted' } } }, { id: 'l', component: 'Text', text: 'x' }];
    // The envelope parser reads components as opaque; the renderer checks them against its catalog.
    const catalog = createLabCatalog({});
    const renderer = createA2uiInterpreter({ catalog, clock: { nowMs: () => 0 }, ids: { next: () => 'id' } });
    renderer.applyAgentMessage({ raw: { version: 'v1.0', createSurface: { surfaceId: 's', catalogId: catalog.catalogId } } });
    const applied = renderer.applyAgentMessage({ raw: { version: 'v1.0', updateComponents: { surfaceId: 's', components: forged } } });
    expect(JSON.stringify(applied.rendererMessages)).toContain('RESERVED_ACTION_NAME');
    expect(renderer.getRoot({ surfaceId: 's' })).toBeUndefined();
    const empty = exchangesWith();
    const outcome = await renderA2uiSurface({ exchanges: empty.exchanges, emitSurface: async () => undefined, toolId: 't', principalId: 'p', components: [], ...renderProtocol }, { rejectionGraceMs: 5 });
    expect(outcome).toMatchObject({ rendered: false, reason: 'schema-rejected' });
    expect(empty.closed()).toBe(1);
  });
});

describe('renderA2uiSurface when the opening message is refused', () => {
  test('a refused createSurface is schema-rejected with the parser label, draws nothing and still closes', async () => {
    const emitted: SurfaceEmission[] = [];
    const { exchanges, closed } = exchangesWith();
    const parseAgentMessage: typeof parseAgentToRendererMessage = ({ raw }) =>
      typeof raw === 'object' && raw !== null && 'createSurface' in raw ? { ok: false as const, code: 'VALIDATION_FAILED' as const, message: 'catalog not offered' } : parseAgentToRendererMessage({ raw });
    const outcome = await renderA2uiSurface({ exchanges, emitSurface: async (emission) => { emitted.push(emission); }, toolId: 't', principalId: 'p', components: tree, ...renderProtocol, parseAgentMessage }, { rejectionGraceMs: 5 });
    expect(outcome).toEqual({ rendered: false, renderStatus: 'failed', reason: 'schema-rejected', detail: 'catalog not offered' });
    expect(emitted).toEqual([]);
    expect(closed()).toBe(1);
  });
});

describe('a2uiActionOf', () => {
  test('reads an action payload and refuses to guess at any other shape', async () => {
    const { a2uiActionOf } = await import('../render-surface.js');
    const action = { name: 'go', surfaceId: 's', sourceComponentId: 'b', timestamp: 't', context: { step: 1 } };
    expect(a2uiActionOf({ params: { message: { action } } })).toEqual(action);
    expect(a2uiActionOf({ params: { message: { error: { message: 'x' } } } })).toBeUndefined();
    expect(a2uiActionOf({ params: { message: null } })).toBeUndefined();
    expect(a2uiActionOf({ params: {} })).toBeUndefined();
    expect(a2uiActionOf({ params: { message: { action: { ...action, name: 'jini.surfaceMounted' } } } })).toBeUndefined();
  });
});

describe('validatedA2uiMessage', () => {
  test('returns a valid message as parsed and refuses an invalid one by label', async () => {
    const { validatedA2uiMessage } = await import('../render-surface.js');
    const valid = { version: 'v1.0', deleteSurface: { surfaceId: 's1' } };
    expect(validatedA2uiMessage({ message: valid, label: 'tool_x', ...protocol })).toEqual(valid);
    expect(() => validatedA2uiMessage({ message: { version: 'v1.0', deleteSurface: {} }, label: 'tool_x', ...protocol }))
      .toThrow(/^tool_x: refusing to emit a message that fails its own schema: /);
  });
});

describe('withA2uiExchange', () => {
  function recordingExchanges(answers: unknown[]) {
    const bindings: unknown[] = [];
    let closed = 0;
    const exchange = { id: 'surface-9', receive: () => Promise.resolve(answers.shift() ?? { status: 'abandoned' }), close: () => { closed += 1; } };
    const exchanges = { open: (args: { binding: unknown }) => { bindings.push(args.binding); return exchange; } } as unknown as SurfaceExchangeStore;
    return { exchanges, bindings, closed: () => closed };
  }

  test('binds the a2ui channel, emits validated messages, exposes surfaceId=exchange id and always closes', async () => {
    const { withA2uiExchange } = await import('../render-surface.js');
    const emitted: SurfaceEmission[] = [];
    const { exchanges, bindings, closed } = recordingExchanges([{ status: 'received', params: {} }]);
    const controller = new AbortController();
    const result = await withA2uiExchange({ exchanges, emitSurface: async (e) => { emitted.push(e); }, toolId: 't', principalId: 'p', signal: controller.signal, ...protocol,
      run: async ({ surfaceId, emit, receive }) => {
        await emit({ version: 'v1.0', deleteSurface: { surfaceId } });
        return { surfaceId, first: await receive() };
      } });
    expect(result).toEqual({ surfaceId: 'surface-9', first: { status: 'received', params: {} } });
    expect(bindings).toEqual([{ toolId: 't', principalId: 'p', channel: 'a2ui' }]);
    expect(emitted).toEqual([{ channel: 'a2ui', payload: { message: { version: 'v1.0', deleteSurface: { surfaceId: 'surface-9' } } } }]);
    expect(closed()).toBe(1);
  });

  test('an invalid outgoing message throws by tool id and still closes; an abort closes early', async () => {
    const { withA2uiExchange } = await import('../render-surface.js');
    const first = recordingExchanges([]);
    await expect(withA2uiExchange({ exchanges: first.exchanges, emitSurface: async () => undefined, toolId: 'tool_y', principalId: 'p', signal: new AbortController().signal, ...protocol,
      run: async ({ emit }) => emit({ version: 'v1.0', deleteSurface: {} } as never) })).rejects.toThrow(/^tool_y: refusing/);
    expect(first.closed()).toBe(1);

    const second = recordingExchanges([]);
    const controller = new AbortController();
    await withA2uiExchange({ exchanges: second.exchanges, emitSurface: async () => undefined, toolId: 't', principalId: 'p', signal: controller.signal, ...protocol,
      run: async () => { controller.abort(); return second.closed(); } }).then((closedDuringRun) => expect(closedDuringRun).toBe(1));
    expect(second.closed()).toBe(2);
  });
});

describe('createRenderUiToolRegistrations', () => {
  const tool = {
    name: 'draw', description: 'draws', sideEffects: 'none' as const, authorization: { permission: 'p' },
    inputSchema: { type: 'object', additionalProperties: false, required: ['components'], properties: { components: { type: 'array' } } },
  };
  const copy = { noSurfaceChannelNote: 'no channel', renderedNote: 'drawn', rejectedNote: 'refused' };
  test('carries the host catalog’s example and notes to discovery', () => {
    const authored = { inputExample: { components: tree }, usageNotes: 'Use the components from the active catalog.' };
    const [registration] = createRenderUiToolRegistrations({ tool: { ...tool, ...authored }, exchanges: exchangesWith().exchanges,
      copy, ...renderProtocol, registration: { domain: 'draw', catalogModule: 'host/draw.ts', metadata: {}, derivedRisk: new Map([['draw', 'none']]) } });
    expect(registration?.descriptor).toMatchObject(authored);
  });
  function handlerFor(answer?: unknown) {
    const { exchanges } = exchangesWith(answer);
    const [registration] = createRenderUiToolRegistrations(
      { tool, exchanges, copy, ...renderProtocol, registration: { domain: 'draw', catalogModule: 'host/draw.ts', metadata: {}, derivedRisk: new Map([['draw', 'none']]) } },
      { rejectionGraceMs: 5 },
    );
    return (input: unknown, emitSurface?: () => Promise<void>) =>
      registration!.handler({ principal: { id: 'p' }, input } as never, emitSurface ? { emitSurface } : {});
  }

  test('answers with the host copy for each outcome and never draws without a channel', async () => {
    await expect(handlerFor()({ components: tree })).resolves.toEqual({ rendered: false, renderStatus: 'failed', reason: 'no-surface-channel', note: 'no channel' });
    await expect(handlerFor()({ components: tree }, async () => undefined)).resolves.toStrictEqual({ delivered: true, renderStatus: 'unconfirmed', note: expect.stringContaining('Do not send it again') });
    const drawn = { status: 'received', params: { message: { action: { name: 'jini.surfaceMounted', context: { renderStatus: 'drawn' } } } } };
    await expect(handlerFor(drawn)({ components: tree }, async () => undefined)).resolves.toStrictEqual({ rendered: true, renderStatus: 'drawn', note: 'drawn' });
    await expect(handlerFor()({}, async () => undefined)).resolves.toMatchObject({ rendered: false, reason: 'schema-rejected' });
    const refused = { status: 'received', params: { message: { error: { message: 'bad prop' } } } };
    await expect(handlerFor(refused)({ components: tree }, async () => undefined))
      .resolves.toEqual({ rendered: false, reason: 'rejected-by-renderer', detail: 'bad prop', note: 'refused', renderStatus: 'failed' });
  });

  test('without a grace override it waits the default four seconds for a renderer refusal', async () => {
    vi.useFakeTimers();
    try {
      const refused = { status: 'received', params: { message: { error: { message: 'late refusal' } } } };
      const exchange = { id: 'surface-1', close: () => undefined,
        receive: () => new Promise((resolve) => { setTimeout(() => resolve(refused), 3_900); }) };
      const [registration] = createRenderUiToolRegistrations(
        { tool, exchanges: { open: () => exchange } as unknown as SurfaceExchangeStore, copy, ...renderProtocol,
          registration: { domain: 'draw', catalogModule: 'host/draw.ts', metadata: {}, derivedRisk: new Map([['draw', 'none']]) } },
      );
      const result = registration!.handler({ principal: { id: 'p' }, input: { components: tree } } as never, { emitSurface: async () => undefined });
      await vi.advanceTimersByTimeAsync(4_000);
      await expect(result).resolves.toEqual({ rendered: false, reason: 'rejected-by-renderer', detail: 'late refusal', note: 'refused', renderStatus: 'failed' });
    } finally { vi.useRealTimers(); }
  });
});
