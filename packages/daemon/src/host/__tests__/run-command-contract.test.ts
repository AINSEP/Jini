import { createToolRegistry } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { createToolExecutor } from '../../tool-executor.js';
import { createRunToolViews } from '../run-tools.js';

it('enforces the exact schema and example published by the caller-scoped registry', async () => {
  const localRegistry = createToolRegistry({});
  const principal = { id: 'owner' };
  const handler = vi.fn(async () => 'ok');
  const usageNotes = 'Use a page in this workspace.';
  const schema = (ids: string[]) => ({ type: 'object', properties: { page: { enum: ids } }, required: ['page'] });
  const publicSchema = schema(['public']);
  localRegistry.register({ descriptor: { id: 'open', inputSchema: schema(['private', 'public']), inputExample: { page: 'private' } },
    policy: { authorize: () => 'allow' }, handler });
  const views = createRunToolViews({ localRegistry, localExecutor: createToolExecutor({ registry: localRegistry }), catalogFor: () => ({
    search: () => [], describe: () => ({ id: 'open', description: 'Open a page', inputSchema: publicSchema, source: 'run', inputExample: { page: 'public' }, usageNotes }),
  }) });
  try {
    await views.prepare({ runId: 'run', principal, scope: null });
    const invoke = (page: string) => views.executor.execute({ principal, run: { id: 'run' }, toolId: 'open', input: { page } }, { validateCommandInput: true });
    const rejected = await invoke('private');
    expect(rejected).toMatchObject({ status: 'failed', failureStage: 'invalid_command_arguments', inputRecovery: {
      command: { inputSchema: publicSchema, inputExample: { page: 'public' }, usageNotes },
      issues: [{ path: '/page', kind: 'invalid', schema: { enum: ['public'] } }],
    } });
    expect(JSON.stringify(rejected)).not.toContain('private');
    expect(handler).not.toHaveBeenCalled();
    expect(await invoke('public')).toMatchObject({ status: 'completed', output: 'ok' });
    expect(handler).toHaveBeenCalledOnce();
  } finally { await views.close({}); }
});
