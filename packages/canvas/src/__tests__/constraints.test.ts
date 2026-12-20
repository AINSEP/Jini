import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';
import { expect, it } from 'vitest';
import { createCanvasHtmlPort, createDesignCanvas, type DesignCommandInput } from '../index.js';
import { createMemoryCanvasStore } from '../test-support/memory-store.js';
import { designFixture } from './design-fixture.js';

it('reads authored precedence, applies and resets pins, and rejects ambiguous edits atomically', async () => {
  const { seed, dependencies } = designFixture();
  const original = '<main data-agent-element="parent" style="display:grid!important;display:block;grid-template-columns:2fr 1fr">' +
    '<div data-agent-element="child" style="position:relative!important;position:static;height:40px;color:red"></div>' +
    '<div data-agent-element="authored" style="translate:-50% 0"></div></main>';
  const store = createMemoryCanvasStore({ boards: [{ ...seed, screens: [
    { ...seed.screens[0]!, html: original },
    { ...seed.screens[0]!, id: 'empty', html: '<main></main>' },
  ] }] });
  const canvas = createDesignCanvas({ ...dependencies, store, html: createCanvasHtmlPort({ scan: scanHtmlRegions }) });
  const registry = createToolRegistry({});
  canvas.register({ registry });
  const executor = createToolExecutor({ registry }, { delegate: {} });
  const turn = { boardId: seed.id, principal: dependencies.principal, run: { id: 'constraints' } };
  const address = { boardId: seed.id, screenId: 'start' };
  const read = (screenId = 'start', handle?: string) => executor.execute({
    ...turn, toolId: 'design.screen.layout', input: { ...address, screenId, ...(handle === undefined ? {} : { handle }) },
  });
  const set = (input: DesignCommandInput<'design.screen.setConstraints'>) =>
    executor.execute({ ...turn, toolId: 'design.screen.setConstraints', input });
  const horizontal = { pin: 'center' } as const;
  const vertical = { pin: 'stretch', start: 8, end: 12 } as const;
  const pin = { ...address, handle: 'child', expectedRevision: 0, position: 'absolute', horizontal, vertical } as const;

  expect((await read()).output).toMatchObject({ revision: 0, measurementCoverage: 'unbound', entries: [
    { handle: 'parent', mode: 'unknown' }, { handle: 'child', position: 'relative' }, { handle: 'authored' },
  ] });
  expect((await read('empty')).output).toEqual({ revision: 0, measurementCoverage: 'unbound', entries: [] });
  expect(await set({ ...pin, horizontal: { pin: 'scale' as const, start: 60, end: 40 } })).toMatchObject({
    status: 'failed', error: 'Percentage offsets on horizontal must total less than 100. Details: canvas.constraints.scale',
  });
  expect(await set({ ...pin, handle: 'authored' })).toMatchObject({
    status: 'failed', error: 'Resolve translate on authored before applying layout. Details: canvas.layout.conflict',
  });
  expect(await store.read({ boardId: seed.id })).toMatchObject({ revision: 0, screens: [{ html: original }, { id: 'empty' }] });
  expect(await store.checkpoints({ boardId: seed.id })).toEqual([]);

  expect(await set(pin)).toMatchObject({ status: 'completed', output: { revision: 1 } });
  expect((await read('start', 'child')).output).toMatchObject({
    revision: 1, entries: [{ position: 'absolute', anchors: { horizontal, vertical } }],
  });
  expect(await set({ ...address, handle: 'child', expectedRevision: 1, position: 'relative' }))
    .toMatchObject({ status: 'completed', output: { revision: 2 } });
  expect((await read('start', 'child')).output).toEqual({
    revision: 2, measurementCoverage: 'unbound', entries: [{
      handle: 'child', mode: 'unknown', sizing: 'unknown', position: 'relative',
      declarations: [
        { property: 'position', value: 'relative', important: true },
        { property: 'position', value: 'relative', important: false },
        { property: 'height', value: 'auto', important: false },
        { property: 'color', value: 'red', important: false },
      ],
    }],
  });
  await canvas.finishTurn({ ...turn, status: 'completed' });
  expect(await store.checkpoints({ boardId: seed.id })).toMatchObject([
    { status: 'completed', before: { revision: 0 }, after: { revision: 2 } },
  ]);
});
