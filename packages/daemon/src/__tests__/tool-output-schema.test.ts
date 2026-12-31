import { createToolRegistry } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { createToolExecutor } from '../tool-executor.js';

const outputSchema = { type: 'object', properties: { count: { type: 'number' } }, required: ['count'] };

function fixture() {
  const registry = createToolRegistry({});
  const reportMismatch = vi.fn();
  const policy = { authorize: () => 'allow' as const };
  registry.register({ descriptor: { id: 'save', outputSchema, sideEffects: 'mutates-durable-state' }, policy,
    handler: async ctx => { ctx.noteDurableChange?.(); return { count: 'private' }; } });
  registry.register({ descriptor: { id: 'read', outputSchema, readOnly: true }, policy, handler: async () => ({}) });
  registry.register({ descriptor: { id: 'valid', outputSchema }, policy, handler: async () => ({ count: 1 }) });
  registry.register({ descriptor: { id: 'plain' }, policy, handler: async () => 'ok' });
  const executor = createToolExecutor({ registry }, { outputValidation: { mode: 'json-schema', reportMismatch } });
  return { reportMismatch, call: (toolId: string) => executor.execute({ principal: { id: 'owner' }, run: { id: 'run' }, toolId, input: {} }) };
}

it('reports a saved write and only the declared field', async () => {
  const { call, reportMismatch } = fixture();
  const result = await call('save');
  expect(result).toMatchObject({ status: 'failed', workSaved: true, errorCode: 'TOOL_OUTPUT_SCHEMA_MISMATCH' });
  expect(result.error).toContain('count. The write was saved. Do not repeat it.');
  expect(reportMismatch.mock.calls).toEqual([[{ toolId: 'save', code: result.errorCode, field: 'count' }]]);
  expect(JSON.stringify(result)).not.toContain('private');
});

it('names missing fields and leaves valid or undeclared outputs alone', async () => {
  const { call, reportMismatch } = fixture();
  expect((await call('read')).error).toContain('count');
  expect((await call('valid')).output).toEqual({ count: 1 });
  expect((await call('plain')).output).toBe('ok');
  expect(reportMismatch).toHaveBeenCalledTimes(1);
});
