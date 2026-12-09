import { expect, it, vi } from 'vitest';
import { z } from 'zod';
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
});
