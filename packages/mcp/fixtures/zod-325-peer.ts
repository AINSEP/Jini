import { expect, it, vi } from 'vitest';
import { z as nativeZod } from 'zod';
import peer from 'zod/package.json';
import { z } from 'zod/v4';
import { createCommandSurface, defineCommand } from '@jini-ai/mcp/zod';

it('uses the installed Zod 3.25 v4 compatibility entry to parse dispatch input', async () => {
  expect(peer.version, 'the isolated resolver must use the Zod 3.25 dependency').toMatch(/^3\.25\./u);
  expect(nativeZod).not.toHaveProperty('toJSONSchema');
  const input = z.object({
    quantity: z.string().transform(Number).refine(async value => Number.isInteger(value) && value > 0),
    label: z.string().default('compatibility-default'),
  }).strict();
  const command = defineCommand({ id: 'compatibility.read', description: 'Read a compatibility sample', input,
    example: { quantity: '3' } });
  const dispatch = vi.fn(({ input: parsed }) => parsed);
  const surface = createCommandSurface({ commands: [command], dispatch });
  const run = (quantity: string) => surface.call({
    name: 'execute_delegated_tool', input: { toolId: command.id, input: { quantity } },
  });
  expect(await run('0')).toMatchObject({ isError: true, structuredContent: {
    stage: 'invalid_command_arguments', command: { inputExample: { quantity: '3' } },
    issues: [{ path: '/quantity', kind: 'invalid', schema: { type: 'string' } }],
  } });
  expect(dispatch).not.toHaveBeenCalled();
  expect(await run('3')).not.toHaveProperty('isError');
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ command, input: { quantity: 3, label: 'compatibility-default' } }),
    undefined,
  );
});
