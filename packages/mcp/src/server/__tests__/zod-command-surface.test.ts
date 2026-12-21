import { expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod/v4';
import { createCommandSurface, defineCommand } from '../../zod.js';

it('publishes the Zod input shape without a per-command wrapper and retains host extras by identity', async () => {
  const command = defineCommand({ id: 'measure', description: 'Record a temperature', readOnly: true,
    input: z.object({ celsius: z.string().transform(Number) }).strict(), example: { celsius: '12' },
    serviceName: 'weather-store',
  });
  const dispatch = vi.fn(({ input }) => input.celsius);
  const surface = createCommandSurface({ commands: [command], dispatch });
  const invalid = await surface.call({ name: 'execute_delegated_tool', input: { toolId: command.id, input: { celsius: 12 } } });
  expect(invalid).toMatchObject({ isError: true, structuredContent: { command: { inputExample: { celsius: '12' },
    inputSchema: { properties: { celsius: { type: 'string' } } } }, issues: [expect.objectContaining({ path: '/celsius' })] } });
  expect(dispatch).not.toHaveBeenCalled();
  const valid = await surface.call({ name: 'execute_delegated_tool', input: { toolId: command.id, input: { celsius: '12' } } });
  expect(valid.content).toEqual([{ type: 'text', text: '12' }]);
  expect(dispatch.mock.calls[0]?.[0].command).toBe(command);
  expect(dispatch.mock.calls[0]?.[0].input).toEqual({ celsius: 12 });
});

it('rejects a Zod refinement inline, then dispatches exactly one parsed value with defaults and transforms', async () => {
  const command = defineCommand({ id: 'schedule', description: 'Schedule a duration', input: z.object({
    duration: z.string().transform(Number).refine(async seconds => seconds > 0, {
      message: 'Provider-only refinement details must not appear in the response.',
    }),
    reason: z.string().default('scheduled'),
  }).strict(), example: { duration: '20' } });
  const observed = vi.fn<(input: { duration: number; reason: string }) => void>();
  const surface = createCommandSurface({ commands: [command], dispatch({ input }) {
    expectTypeOf(input).toEqualTypeOf<{ duration: number; reason: string }>();
    observed(input);
    return input;
  } });
  const execute = (duration: string) => surface.call({
    name: 'execute_delegated_tool', input: { toolId: command.id, input: { duration } },
  });
  const failed = await execute('0');
  expect(failed).toMatchObject({ isError: true, structuredContent: {
    stage: 'invalid_command_arguments',
    command: { inputExample: { duration: '20' }, inputSchema: { required: ['duration'] } },
    issues: [{ path: '/duration', kind: 'invalid', schema: { type: 'string' } }],
  } });
  expect(JSON.stringify(failed)).not.toContain('Provider-only refinement details');
  expect(observed).not.toHaveBeenCalled();
  const valid = await execute('20');
  expect(valid).not.toHaveProperty('isError');
  expect(valid.content).toEqual([{ type: 'text', text: expect.any(String) }]);
  const text = (valid.content[0] as { text: string }).text;
  expect(JSON.parse(text)).toEqual({ duration: 20, reason: 'scheduled' });
  expect(observed).toHaveBeenCalledExactlyOnceWith({ duration: 20, reason: 'scheduled' });
});

it('reports precise field pointers when a Zod pipeline narrows an open input value', async () => {
  const command = defineCommand({ id: 'quantity', description: 'Check an open payload',
    input: z.object({ payload: z.unknown() }).pipe(z.object({ payload: z.array(z.object({ count: z.number() }).strict()) })),
    example: { payload: [{ count: 1 }] },
  });
  const dispatch = vi.fn();
  const surface = createCommandSurface({ commands: [command], dispatch });
  const execute = (payload: unknown) => surface.call({
    name: 'execute_delegated_tool', input: { toolId: command.id, input: { payload } },
  });
  expect(await execute([{}])).toMatchObject({ isError: true, structuredContent: {
    issues: [{ path: '/payload/0/count', kind: 'missing', schema: {}, expectedType: 'number', receivedType: 'undefined' }],
  } });
  const wrong = await execute([{ count: 'many', 'other/key': true }]);
  expect(wrong).toMatchObject({ isError: true, structuredContent: {
    issues: expect.arrayContaining([
      { path: '/payload/0/count', kind: 'wrong_type', schema: {}, expectedType: 'number', receivedType: 'string' },
      { path: '/payload/0/other~1key', kind: 'unknown', schema: { additionalProperties: false }, receivedType: 'boolean' },
    ]),
  } });
  expect(dispatch).not.toHaveBeenCalled();
  expect(JSON.stringify(wrong.content)).toContain('[jini:invalid_command_arguments]');
  expect(JSON.stringify(wrong)).not.toContain('many');
  expect(await execute([{ count: 1 }])).not.toHaveProperty('isError');
  expect(dispatch).toHaveBeenCalledOnce();
});

it('types and dispatches root-level Zod outputs without requiring them to be JSON objects', async () => {
  const read = defineCommand({ id: 'read-date', description: 'Read a date', readOnly: true,
    input: z.object({ day: z.string() }).transform(({ day }) => new Date(day)), example: { day: '2026-07-10' } });
  const plain = defineCommand({ id: 'plain-value', description: 'Read a plain value',
    input: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'] } });
  const surface = createCommandSurface({
    commands: () => ({ revision: 1, commands: [read, plain] as const }),
    dispatch(call) {
      if (call.toolId === 'read-date') {
        expectTypeOf(call.input).toEqualTypeOf<Date>();
        return call.input.toISOString();
      }
      expectTypeOf(call.input).toEqualTypeOf<Record<string, unknown>>();
      return call.input.label;
    },
  });
  expect(await surface.call({ name: 'execute_readonly_delegated_tool',
    input: { toolId: read.id, input: { day: '2026-07-10' } } })).toEqual({ content: [{ type: 'text', text: '2026-07-10T00:00:00.000Z' }] });
  expect(await surface.call({ name: 'execute_delegated_tool',
    input: { toolId: plain.id, input: { label: 'kept' } } })).toEqual({ content: [{ type: 'text', text: 'kept' }] });
});
