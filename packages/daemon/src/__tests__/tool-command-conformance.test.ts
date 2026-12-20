import { describe, expect, it, vi } from 'vitest';
import { createToolRegistry, type ToolDescriptor } from '@jini-ai/core';
import { createToolExecutor } from '../tool-executor.js';

const schema = {
  type: 'object', additionalProperties: false,
  properties: { at: { type: 'number' }, every: { type: 'number' } },
  not: { required: ['at', 'every'] },
};

function command(options: Partial<Omit<ToolDescriptor, 'inputExample'>> & { inputExample?: ToolDescriptor['inputExample'] } = {}, invocationSchema?: unknown) {
  const registry = createToolRegistry({});
  const { inputExample, ...definition } = { id: 'preview', requiresConfirmation: true, inputSchema: schema, inputExample: { at: 1 }, ...options };
  const descriptor = { ...definition, ...(inputExample === undefined ? {} : { inputExample }) };
  const handler = vi.fn(async () => 'preview');
  const onConfirm = vi.fn(() => 'confirm' as const);
  registry.register({ descriptor, handler, policy: { authorize: () => 'allow' }, ...(invocationSchema === undefined ? {} : { invocationSchema }) });
  const executor = createToolExecutor({ registry }, { delegate: { onConfirm } });
  const invoke = (input: unknown) => executor.execute({ principal: { id: 'actor' }, run: { id: 'run' }, toolId: descriptor.id, input }, { validateCommandInput: true });
  return { handler, invoke, onConfirm, registry };
}

describe('published registry command conformance', () => {
  it('validates the published JSON Schema without skipping unsupported Zod keywords', async () => {
    const { handler, invoke, onConfirm, registry } = command();
    expect(registry.list({})).toEqual([expect.objectContaining({ id: 'preview', inputSchema: schema, inputExample: { at: 1 } })]);
    const invalid = await invoke({ at: 1, every: 2 });
    expect(invalid).toMatchObject({ status: 'failed', errorKind: 'validation', inputRecovery: {
      stage: 'invalid_command_arguments', command: { inputSchema: schema, inputExample: { at: 1 } },
      issues: [{ path: '', kind: 'invalid', schema }],
    } });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(await invoke({ at: 1 })).toMatchObject({ status: 'completed', output: 'preview' });
    expect(handler).toHaveBeenCalledOnce();
  });

  it('never executes an invalid registry entry, even for an input that would otherwise validate', async () => {
    // Examples are optional hints in 0.7.12; an invalid schema still makes the command unavailable.
    const { handler, invoke, onConfirm, registry } = command({ inputSchema: 'not a schema object' });
    const unavailable = expect.stringMatching(/preview.*input schema/i);
    expect(registry.list({})).toEqual([expect.objectContaining({ id: 'preview', unavailableReason: unavailable })]);
    expect(await invoke({ at: 1 })).toMatchObject({ status: 'failed', errorKind: 'validation', error: unavailable });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('publishes authored status while validating and confirming a registered command', async () => {
    const unavailableReason = 'The preview service is offline.';
    const { handler, invoke, onConfirm, registry } = command({ unavailableReason });
    expect(registry.list({})).toEqual([expect.objectContaining({ id: 'preview', unavailableReason, inputSchema: schema })]);
    expect(await invoke({ at: 'invalid' })).toMatchObject({ status: 'failed', errorKind: 'validation' });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(await invoke({ at: 1 })).toMatchObject({ status: 'completed', output: 'preview' });
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledOnce();
  });

  it('ignores an invalid example while enforcing schema validation and confirmation', async () => {
    const { handler, invoke, onConfirm, registry } = command({ inputExample: { at: 'not a number' } });
    expect(registry.list({})).toEqual([{ id: 'preview', requiresConfirmation: true, inputSchema: schema }]);
    expect(await invoke({ at: 'not a number' })).toMatchObject({ status: 'failed', errorKind: 'validation', inputRecovery: {
      command: { inputSchema: schema }, issues: [{ path: '/at', kind: 'wrong_type' }],
    } });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(await invoke({ at: 1 })).toMatchObject({ status: 'completed', output: 'preview' });
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledOnce();
  });

  it('still validates and invokes a registry command with no generated or authored example', async () => {
    const inputSchema = { type: 'object', properties: { key: { type: 'string', pattern: '^(?=.{101}$)[A-Z]+$' } }, required: ['key'] };
    const { handler, invoke, onConfirm, registry } = command({ inputSchema, inputExample: undefined });
    expect(registry.list({})[0]).not.toHaveProperty('inputExample');
    expect(await invoke({ key: 'short' })).toMatchObject({ status: 'failed', errorKind: 'validation', inputRecovery: {
      command: { inputSchema }, issues: [{ path: '/key', kind: 'invalid' }],
    } });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(await invoke({ key: 'A'.repeat(101) })).toMatchObject({ status: 'completed', output: 'preview' });
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledOnce();
  });

  it('checks a schema-less operation as a zero-argument command on the model gateway', async () => {
    const registry = createToolRegistry({});
    const handler = vi.fn(async () => 'internal');
    registry.register({ descriptor: { id: 'internal' }, handler, policy: { authorize: () => 'allow' } });
    const executor = createToolExecutor({ registry });
    const args = { principal: { id: 'actor' }, run: { id: 'run' }, toolId: 'internal', input: {} };
    expect(registry.list({})).toEqual([expect.objectContaining({ id: 'internal', inputExample: {}, inputSchema: {
      type: 'object', properties: {}, additionalProperties: false,
    } })]);
    expect(await executor.execute({ ...args, input: { extra: true } }, { validateCommandInput: true })).toMatchObject({
      status: 'failed', errorKind: 'validation', inputRecovery: { issues: [{ path: '/extra', kind: 'unknown' }] },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(await executor.execute(args, { validateCommandInput: true })).toMatchObject({ status: 'completed' });
    expect(handler).toHaveBeenCalledOnce();
  });

  it('never exposes or uses a private callback schema to validate a public command', async () => {
    const privateSchema = { type: 'object', properties: { receipt: { type: 'string' } }, required: ['receipt'], additionalProperties: false };
    const { handler, invoke } = command({}, privateSchema);
    const rejected = await invoke({ receipt: 'do not disclose' });
    expect(rejected).toMatchObject({ status: 'failed', inputRecovery: { command: { inputSchema: schema }, issues: [
      { path: '/receipt', kind: 'unknown', schema: { additionalProperties: false } },
    ] } });
    expect(JSON.stringify(rejected)).not.toContain('do not disclose');
    expect(handler).not.toHaveBeenCalled();
    expect(await invoke({ at: 1 })).toMatchObject({ status: 'completed' });
    expect(handler).toHaveBeenCalledOnce();
  });
});
