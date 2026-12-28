import { createToolRegistry, ToolInputError, type ToolPolicy, type ToolRegistration } from '@jini-ai/core';
import { expect, test, vi } from 'vitest';
import { createCodeModeRegistration } from '../code-mode.js';
import { runToolScript } from '@jini-ai/sandbox/tool-script';
import { createToolExecutor } from '../tool-executor.js';
import type { NestedReadScope } from '../tool-executor-types.js';

const policy = { authorize: () => 'allow' as const };
const principal = { id: 'reader' };
const run = { id: 'chat' };

function createHarness(children: readonly ToolRegistration[], allowedToolIds = children.map(({ descriptor }) => descriptor.id)) {
  const registry = createToolRegistry({});
  for (const child of children) registry.register(child);
  registry.register(createCodeModeRegistration({ allowedToolIds, policy, runScript: runToolScript }));
  const executor = createToolExecutor({ registry });
  return (source: string, nestedReadScope?: NestedReadScope) =>
    executor.execute({ toolId: 'assistant.code', principal, run, input: { source } }, { nestedReadScope });
}

test('dispatches reads through each policy with the original principal and run', async () => {
  const authorize = vi.fn<ToolPolicy['authorize']>(policy.authorize);
  const execute = createHarness([
    { descriptor: { id: 'notes.search', readOnly: true }, policy: { authorize }, handler: async () => [{ id: '1' }] },
    { descriptor: { id: 'notes.read', readOnly: true }, policy: { authorize }, handler: async ({ input }) => ({ found: input }) },
  ]);
  const result = await execute(`
    const rows = yield ['notes.search', { query: 'example' }];
    return yield ['notes.read', { id: rows[0].id }];
  `);
  expect(result).toMatchObject({ status: 'completed', output: { found: { id: '1' } } });
  expect(authorize.mock.calls).toEqual([
    [expect.objectContaining({ principal, run, input: { query: 'example' } })],
    [expect.objectContaining({ principal, run, input: { id: '1' } })],
  ]);
});

test.each([
  { id: 'notes.delete', readOnly: true, sideEffects: 'deletes-durable-state' },
  { id: 'notes.write', readOnly: false, sideEffects: 'mutates-durable-state' },
  { id: 'notes.host', readOnly: true, metadata: { callerScope: 'host-only' } },
] as const)('stops $id before the child runs', async descriptor => {
  const handler = vi.fn(async () => null);
  const execute = createHarness([{ descriptor, policy, handler }]);
  await expect(execute(`yield ['${descriptor.id}', {}];`)).resolves.toMatchObject({
    status: 'failed', errorKind: 'validation', error: 'This tool is unavailable in the script.',
  });
  expect(handler).not.toHaveBeenCalled();
});

test('cannot call a target outside the host allowlist or captured run scope', async () => {
  const handler = vi.fn(async () => null);
  const target = { descriptor: { id: 'notes.read', readOnly: true }, policy, handler };
  const source = "yield ['notes.read', {}];";
  await expect(createHarness([target], [])(source)).resolves.toMatchObject({ status: 'failed' });
  const scope = vi.fn(() => { throw new ToolInputError({ message: 'Outside the captured scope.' }); });
  await expect(createHarness([target])(source, scope)).resolves.toMatchObject({ status: 'failed', error: 'Outside the captured scope.' });
  expect(scope).toHaveBeenCalledWith({ toolId: 'notes.read' });
  expect(handler).not.toHaveBeenCalled();
});
