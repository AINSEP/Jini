import { createToolRegistry } from '@jini-ai/core';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { expect, it, vi } from 'vitest';
import { createToolExecutor } from '../../tool-executor.js';
import type { ToolExecutor } from '../../tool-executor-types.js';
import { createRunToolViews } from '../run-tools.js';

it('reports a dropped registry example once without affecting invocation or exposing it', async () => {
  const registry = createToolRegistry({});
  const descriptor = { id: 'page.open', inputSchema: { type: 'object', properties: { page: { type: 'string' } }, required: ['page'] },
    inputExample: { page: 23 } };
  const handler = vi.fn(async () => 'opened');
  registry.register({ descriptor, policy: { authorize: () => 'allow' }, handler });
  const { reporter, reports } = createRecordingReporter({ ids: ['ERR-0163-0000-0000-0000'], iso: '2026-12-01T00:00:00Z' });
  const executor = createToolExecutor({ registry }, { failureReporting: { reporter } });
  const [published] = registry.list({});
  expect(published).toEqual({ id: descriptor.id, inputSchema: descriptor.inputSchema });
  const invoke = (page: unknown) => executor.execute({ principal: { id: 'owner' }, run: { id: 'run' },
    toolId: descriptor.id, input: { page } }, { validateCommandInput: true });
  const rejected = await invoke(23);
  expect(rejected).toMatchObject({ status: 'failed', failureStage: 'invalid_command_arguments' });
  expect(rejected.inputRecovery?.command).not.toHaveProperty('inputExample');
  expect(handler).not.toHaveBeenCalled();
  expect(await invoke('published')).toMatchObject({ status: 'completed', output: 'opened' });
  expect(reports).toHaveLength(1);
  expect(reports[0]?.error).toHaveProperty('message', 'page.open: input example ignored — does not match field "/page"');
});

it('enforces the exact schema and example published by the caller-scoped registry', async () => {
  const localRegistry = createToolRegistry({});
  const principal = { id: 'owner' };
  const handler = vi.fn(async () => 'ok');
  const usageNotes = 'Use a page in this workspace.';
  const schema = (ids: string[]) => ({ type: 'object', properties: { page: { enum: ids } }, required: ['page'] });
  const publicSchema = schema(['public']);
  localRegistry.register({ descriptor: { id: 'open', inputSchema: schema(['private', 'public']), inputExample: { page: 'private' } },
    policy: { authorize: () => 'allow' }, handler });
  const localExecutor = createToolExecutor({ registry: localRegistry });
  const views = createRunToolViews({ localRegistry, localExecutor, catalogFor: () => ({
    search: () => [], describe: () => ({ id: 'open', description: 'Open a page', inputSchema: publicSchema, source: 'run', inputExample: { page: 'public' }, usageNotes }),
  }) });
  try {
    await views.prepare({ runId: 'run', principal, scope: null });
    const invoke = (page: string) => views.executor.execute({ principal, run: { id: 'run' }, toolId: 'open', input: { page } }, { validateCommandInput: true });
    // Direct callers must also stay within the published contract when no validation option is supplied.
    const direct = await views.executor.execute({ principal, run: { id: 'run' }, toolId: 'open', input: { page: 'private' } });
    expect(direct).toMatchObject({ status: 'failed', failureStage: 'invalid_command_arguments' });
    const rejected = await invoke('private');
    expect(rejected).toMatchObject({ status: 'failed', failureStage: 'invalid_command_arguments', inputRecovery: {
      command: { inputSchema: publicSchema, inputExample: { page: 'public' }, usageNotes },
      issues: [{ path: '/page', kind: 'invalid', schema: { enum: ['public'] } }],
    } });
    expect(JSON.stringify(rejected)).not.toContain('private');
    expect(handler).not.toHaveBeenCalled();
    expect(localExecutor.getAuditRecord({ executionId: rejected.executionId })?.events.map(({ phase }) => phase)).toEqual(['requested', 'authorized', 'failed']);
    expect(await invoke('public')).toMatchObject({ status: 'completed', output: 'ok' });
    expect(handler).toHaveBeenCalledOnce();
  } finally { await views.close({}); }
});

it('keeps the scoped command callable without widening its schema when its example is invalid', async () => {
  const localRegistry = createToolRegistry({});
  const principal = { id: 'owner' };
  const broken = vi.fn(async () => 'broken');
  const healthy = vi.fn(async () => 'healthy');
  const schema = (values: string[]) => ({ type: 'object', properties: { page: { enum: values } }, required: ['page'] });
  const restricted = { id: 'scoped.broken', inputSchema: schema(['private', 'public']), inputExample: { page: 'private' } };
  const working = { id: 'scoped.working', inputSchema: schema(['public']), inputExample: { page: 'public' } };
  const policy = { authorize: () => 'allow' as const };
  localRegistry.register({ descriptor: restricted, policy, handler: broken });
  localRegistry.register({ descriptor: working, policy, handler: healthy });
  const views = createRunToolViews({ localRegistry, localExecutor: createToolExecutor({ registry: localRegistry }), catalogFor: () => ({
    search: () => [], describe: ({ id }) => id === restricted.id
      ? { ...restricted, inputSchema: schema(['public']), description: 'Open a restricted page', source: 'run' }
      : { ...working, description: 'Open a public page', source: 'run' },
  }) });
  try {
    await views.prepare({ runId: 'run', principal, scope: null });
    const execute = (toolId: string, page = 'public') => views.executor.execute({ principal, run: { id: 'run' }, toolId, input: { page } }, { validateCommandInput: true });
    const described = views.get({ runId: 'run' })?.catalog?.describe({ id: restricted.id });
    expect(described).toMatchObject({ id: restricted.id, inputSchema: schema(['public']) });
    expect(described).not.toHaveProperty('inputExample');
    expect(described).not.toHaveProperty('unavailableReason');
    expect(await execute(restricted.id, 'private')).toMatchObject({ status: 'failed', failureStage: 'invalid_command_arguments' });
    expect(broken).not.toHaveBeenCalled();
    expect(await execute(restricted.id)).toMatchObject({ status: 'completed', output: 'broken' });
    expect(broken).toHaveBeenCalledOnce();
    expect(await execute(working.id)).toMatchObject({ status: 'completed', output: 'healthy' });
    expect(healthy).toHaveBeenCalledOnce();
  } finally { await views.close({}); }
});

it('enforces the narrowed contract before dispatch to a remote owning executor', async () => {
  const localRegistry = createToolRegistry({});
  const principal = { id: 'owner' };
  const toolId = 'site.open';
  const schema = (values: string[]) => ({ type: 'object', properties: { page: { enum: values } }, required: ['page'] });
  const published = { id: toolId, description: 'Open a public page', source: 'run', inputSchema: schema(['public']),
    inputExample: { page: 'public' }, usageNotes: 'Use a public page in this workspace.' };
  const remote = { execute: vi.fn<ToolExecutor['execute']>(async () => ({ executionId: 'remote', status: 'completed', output: 'opened' })),
    cancel: vi.fn(), resumeConfirmation: vi.fn(), getAuditRecord: () => null } satisfies ToolExecutor;
  const views = createRunToolViews({ localRegistry, localExecutor: createToolExecutor({ registry: localRegistry }),
    prepareRun: () => ({ descriptors: [{ ...published, inputSchema: schema(['private', 'public']) }], executor: remote }),
    catalogFor: () => ({ search: () => [], describe: () => ({ ...published, sideEffects: 'unknown' }) }) });
  try {
    await views.prepare({ runId: 'run', principal, scope: null });
    const invoke = (page: string) => views.executor.execute({ principal, run: { id: 'run' }, toolId, input: { page } }, { validateCommandInput: true });
    // Direct callers must also stay within the published contract when no validation option is supplied.
    const direct = await views.executor.execute({ principal, run: { id: 'run' }, toolId, input: { page: 'private' } });
    expect(direct).toMatchObject({ status: 'failed', failureStage: 'invalid_command_arguments' });
    const rejected = await invoke('private');
    expect(rejected).toMatchObject({ status: 'failed', errorKind: 'validation', failureStage: 'invalid_command_arguments', inputRecovery: {
      stage: 'invalid_command_arguments',
      command: { inputSchema: published.inputSchema, inputExample: published.inputExample, usageNotes: published.usageNotes },
      issues: [{ path: '/page', kind: 'invalid', schema: { enum: ['public'] } }],
    } });
    expect(JSON.stringify(rejected)).not.toContain('private');
    expect(remote.execute).not.toHaveBeenCalled();
    expect(await invoke('public')).toMatchObject({ status: 'completed', output: 'opened' });
    expect(remote.execute).toHaveBeenCalledExactlyOnceWith({ principal, run: { id: 'run' }, toolId, input: { page: 'public' } },
      { validateCommandInput: true, signal: expect.any(AbortSignal) });
  } finally { await views.close({}); }
});
