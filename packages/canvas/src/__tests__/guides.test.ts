import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { describe, expect, it, vi } from 'vitest';
import { createDesignCanvas, designCommandSchemas, type DesignCommandInput } from '../index.js';
import { thumbnailSignature } from '../thumbnail-signature.js';
import { designFixture } from './design-fixture.js';

const gridTool = 'design.screen.setGrid';
const guideTool = 'design.screen.setGuides';
const base = { boardId: 'demo', screenId: 'start', expectedRevision: 0 };
const grid = { id: 'columns', kind: 'columns', count: 4, margin: 24, gutter: 16, visible: false } as const;
const guide = { id: 'left', axis: 'x', position: 100.5, color: '#ABC123' } as const;
const gridInput = { ...base, grids: [grid, { id: 'pixels', kind: 'square', step: 1 }] } satisfies DesignCommandInput<typeof gridTool>;
const guideInput = { ...base, guides: [guide, { id: 'upper', axis: 'y', position: -100000 }] } satisfies DesignCommandInput<typeof guideTool>;

describe('screen overlay commands', () => {
  it.each([
    [gridTool, gridInput],
    [guideTool, guideInput],
  ] as const)('registers %s without adapters and obeys executor authorization', async (toolId, input) => {
    const { dependencies, store, seed } = designFixture();
    const { principal, html } = dependencies;
    const registry = createToolRegistry({});
    const authorize = vi.fn(() => 'deny' as const);
    const canvas = createDesignCanvas({ store, html, policy: { authorize } });
    canvas.register({ registry });
    const descriptor = canvas.registrations.find(entry => entry.descriptor.id === toolId)?.descriptor;
    expect(descriptor).toMatchObject({ readOnly: false, sideEffects: 'mutates-durable-state', inputSchema: designCommandSchemas[toolId] });
    const run = { id: 'denied' };
    const executor = createToolExecutor({ registry });
    const result = await executor.execute({ toolId, input, run, principal });
    expect(result.status).toBe('denied');
    expect(authorize).toHaveBeenCalledOnce();
    await canvas.finishTurn({ boardId: base.boardId, run, principal, status: 'failed' });
    expect(await store.read({ boardId: base.boardId })).toEqual(seed);
    expect(await store.checkpoints({ boardId: base.boardId })).toEqual([]);
  });

  it.each([
    [gridTool, { grids: [grid, { ...grid, gutter: 12 }] }, 'guides.duplicate', 'Guide or grid columns occurs twice.'],
    [guideTool, { guides: [guide, { ...guide, position: 24 }] }, 'guides.duplicate', 'Guide or grid left occurs twice.'],
    [guideTool, { guides: Array.from({ length: 201 }, (_, index) => ({ ...guide, id: String(index) })) }, 'input.field', 'guides must be an array of up to 200 entries.'],
    [gridTool, { grids: Array.from({ length: 9 }, (_, index) => ({ ...grid, id: String(index) })) }, 'input.field', 'grids must be an array of up to 8 entries.'],
    [gridTool, { grids: [{ ...grid, gutter: -1 }] }, 'input.field', 'grids[0].gutter must be a safe integer from 0 to 9999.'],
    [gridTool, { grids: [{ ...grid, count: 2, margin: 390, gutter: 20 }] }, 'guides.fit', 'Grid columns leaves no positive track on x.'],
    [gridTool, { grids: [{ ...grid, kind: 'rows', count: 1, margin: 300, gutter: 0 }] }, 'guides.fit', 'Grid columns leaves no positive track on y.'],
    [gridTool, { grids: [{ ...grid, visible: 'false' }] }, 'input.field', 'grids[0].visible must be a boolean.'],
    [gridTool, { grids: [{ ...grid, step: 4 }] }, 'input.field', 'grids[0].step must be a declared field.'],
    [gridTool, { grids: [{ ...grid, color: '#abcd' }] }, 'input.field', 'grids[0].color must be a # followed by six hexadecimal digits.'],
    [guideTool, { guides: [{ ...guide, color: 'red' }] }, 'input.field', 'guides[0].color must be a # followed by six hexadecimal digits.'],
    [guideTool, { guides: [{ ...guide, position: '100' }] }, 'input.field', 'guides[0].position must be a finite number.'],
    [guideTool, { guides: [{ ...guide, position: 100001 }] }, 'input.field', 'guides[0].position must be a number from -100000 to 100000.'],
    [guideTool, { guides: [{ ...guide, handle: 'title' }] }, 'input.field', 'guides[0].handle must be a declared field.'],
    [gridTool, { ...gridInput, expectedRevision: 1 }, 'revision.stale', 'Board demo changed.'],
    [guideTool, { ...guideInput, expectedRevision: 1 }, 'revision.stale', 'Board demo changed.'],
  ] as const)('rejects invalid %s request %# atomically', async (toolId, input, code, message) => {
    const { call, store, seed, canvas, dependencies } = designFixture();
    await expect(call(toolId, { ...base, ...input })).rejects.toMatchObject({
      code: `canvas.${code}`, message: expect.stringContaining(message),
    });
    await canvas.finishTurn({ boardId: base.boardId, run: { id: 'turn' }, principal: dependencies.principal, status: 'failed' });
    expect(await store.read({ boardId: base.boardId })).toEqual(seed);
    expect(await store.checkpoints({ boardId: base.boardId })).toEqual([]);
  });

  it.each([[gridTool, gridInput], [guideTool, guideInput]] as const)('preserves abort and CAS failures for %s', async (toolId, input) => {
    const { call, seed, store, dependencies } = designFixture();
    const commit = vi.fn(async () => false);
    const canvas = createDesignCanvas({ ...dependencies, store: { ...store, commit } });
    const controller = new AbortController();
    const reason = new DOMException('Cancelled overlay change', 'AbortError');
    controller.abort(reason);
    const registration = canvas.registrations.find(entry => entry.descriptor.id === toolId)!;
    const run = { id: 'turn' };
    const { principal } = dependencies;
    await expect(registration.handler({ input, run, principal, executionId: 'aborted', signal: controller.signal })).rejects.toBe(reason);
    expect(commit).not.toHaveBeenCalled();
    await expect(call(toolId, input, canvas)).rejects.toMatchObject({
      code: 'canvas.commit.conflict', message: expect.stringContaining('before the design edit could be saved'),
    });
    expect(commit).toHaveBeenCalledOnce();
    await canvas.finishTurn({ boardId: seed.id, run, principal, status: 'failed' });
    expect(await store.read({ boardId: seed.id })).toEqual(seed);
    expect(await store.checkpoints({ boardId: seed.id })).toEqual([]);
  });

  it('uses the document viewport and accepts both list limits without resizing the card', async () => {
    const { call, store, dependencies } = designFixture();
    const grids = Array.from({ length: 8 }, (_, index) => ({
      id: String(index), kind: 'rows', count: 64, margin: 100, gutter: 7,
    }));
    const guides = Array.from({ length: 200 }, (_, index) => ({ ...guide, id: String(index), position: 100000 }));
    await expect(call('design.screen.setViewport', { ...base, width: 1000 })).resolves.toEqual({ revision: 1 });
    await expect(call(gridTool, { ...base, expectedRevision: 1, grids })).resolves.toEqual({ revision: 2 });
    await expect(call(guideTool, { ...base, expectedRevision: 2, guides })).resolves.toEqual({ revision: 3 });
    await store.finishTurn({ boardId: base.boardId, principal: dependencies.principal, run: { id: 'turn' }, status: 'completed' });
    expect((await store.read({ boardId: base.boardId }))?.screens[0]).toMatchObject({
      width: 800, height: 600, viewportWidth: 1000, grids, guides,
    });
  });

  it('saves, clears, diffs and restores both lists while preserving the thumbnail inputs', async () => {
    const { canvas, dependencies, seed, store } = designFixture();
    const { principal } = dependencies;
    const registry = createToolRegistry({});
    canvas.register({ registry });
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm: () => 'confirm' } });
    const execute = (toolId: string, input: object, id: string) => executor.execute({ toolId, input, principal, run: { id } });
    const finish = (id: string) => canvas.finishTurn({ boardId: seed.id, principal, run: { id }, status: 'completed' });
    const history = () => store.checkpoints({ boardId: seed.id });
    const read = async () => (await store.read({ boardId: seed.id }))!;
    const original = seed.screens[0]!;
    expect(original).not.toHaveProperty('guides');
    expect(original).not.toHaveProperty('grids');

    expect(await execute(gridTool, gridInput, 'populate')).toMatchObject({ status: 'completed', output: { revision: 1 } });
    expect(await execute(guideTool, { ...guideInput, expectedRevision: 1 }, 'populate')).toMatchObject({ status: 'completed', output: { revision: 2 } });
    await finish('populate');
    const populated = await read();
    expect(populated.screens[0]).toEqual({ ...original, grids: gridInput.grids, guides: guideInput.guides });
    expect(populated.screens[1]).toEqual(seed.screens[1]);
    expect(thumbnailSignature({ screen: populated.screens[0]!, board: populated })).toBe(thumbnailSignature({ screen: original, board: seed }));
    expect(await history()).toEqual([expect.objectContaining({ before: seed, after: populated })]);

    expect(await execute(guideTool, { ...guideInput, expectedRevision: 2 }, 'clear')).toMatchObject({ status: 'completed', output: { revision: 2 } });
    expect(await read()).toEqual(populated);
    expect(await execute(gridTool, { ...gridInput, expectedRevision: 2, grids: [] }, 'clear')).toMatchObject({ status: 'completed', output: { revision: 3 } });
    expect(await execute(guideTool, { ...guideInput, expectedRevision: 3, guides: [] }, 'clear')).toMatchObject({ status: 'completed', output: { revision: 4 } });
    await finish('clear');
    const cleared = await read();
    expect(cleared.screens[0]).toEqual({ ...original, grids: [], guides: [] });
    const rows = await history();
    expect(rows).toHaveLength(2);
    const target = { boardId: seed.id, checkpointId: rows[1]!.id };
    expect(await execute('design.checkpoint.diff', target, 'undo')).toMatchObject({
      status: 'completed', output: [{ kind: 'screen', id: 'start', change: 'updated' }],
    });
    expect(await read()).toEqual(cleared);
    expect(await execute('design.checkpoint.restore', { ...target, expectedRevision: 4 }, 'undo')).toMatchObject({ status: 'completed', output: { revision: 5 } });
    await finish('undo');
    expect((await read()).screens).toEqual(populated.screens);
    expect(await history()).toHaveLength(3);
  });
});
