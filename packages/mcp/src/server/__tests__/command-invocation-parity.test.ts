import { expect, it } from 'vitest';
import { META_TOOLS, scriptedCall } from '../command-meta.js';
import { createCommandSurface } from '../command-surface.js';

const open = {
  id: 'stories.open', description: 'Read a story by title.', readOnly: true,
  input: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false },
} as const;

function textOf(result: { content: unknown }): string {
  return (result.content as Array<{ text: string }>)[0]!.text;
}

it('uses one host-authenticated invocation for MCP and provider dispatch and scopes result pages to the actor', async () => {
  const actor = { scope: 'tenant', principal: 'owner', run: 'run' };
  const invocation = { actor, invocationId: 'first' };
  const calls: Array<{ invocation: unknown; operationId: unknown }> = [];
  const surface = createCommandSurface<typeof invocation>({
    commands: [open],
    commandInvocation: context => context,
    normalizeInput: () => { throw new Error('The gated executor owns normalization'); },
    dispatch: call => {
      calls.push({ invocation: call.invocation, operationId: call.operationId });
      return { body: 'x'.repeat(40_000) };
    },
  });
  const input = { title: 'Example' };
  const direct = await surface.call(scriptedCall(open.id, input), { context: invocation });
  await surface.executeTool(scriptedCall(open.id, input), { context: invocation });
  await surface.call({ name: META_TOOLS.executeReadonly, input: { toolId: open.id, input } }, { context: invocation });
  expect(calls).toEqual([
    { invocation, operationId: undefined },
    { invocation, operationId: undefined },
    { invocation, operationId: undefined },
  ]);
  const resultId = textOf(direct).match(/"resultId":"([^"]+)"/u)?.[1];
  expect(resultId).toEqual(expect.any(String));
  const page = { name: META_TOOLS.executeReadonly, input: { toolId: 'read_tool_result', input: { resultId } } };
  const ownerResult = await surface.call(page, { context: { actor, invocationId: 'read' } });
  expect(ownerResult.isError).toBeUndefined();
  expect(textOf(ownerResult)).toContain('xxxxxxxx');
  for (const differentActor of [
    { ...actor, scope: 'other' },
    { ...actor, principal: 'other' },
    { ...actor, run: 'other' },
  ]) {
    const result = await surface.call(page, { context: { actor: differentActor, invocationId: 'read' } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).not.toContain('xxxxxxxx');
  }
});
