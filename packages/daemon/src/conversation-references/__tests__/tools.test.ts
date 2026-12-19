import { createToolRegistry } from '@jini-ai/core';
import { expect, it } from 'vitest';
import { createRunToolViews } from '../../host/run-tools.js';
import { createToolExecutor } from '../../tool-executor.js';
import { inspectCommand } from '../../tool-command-validation.js';
import { buildConversationReferenceTools, type ReferenceScope } from '../index.js';
import { fixture, reference, scope } from './fixture.js';

it('publishes authored examples for both registered conversation-reference commands', () => {
  const { references } = fixture();
  const registrations = buildConversationReferenceTools({ references, scopeOfRun: () => scope });
  expect(registrations.map(({ descriptor }) => descriptor.id)).toEqual(['chat_references_list', 'chat_reference_resolve']);
  const problems = registrations.map(({ descriptor }) => inspectCommand(descriptor, { generateExample: false }))
    .flatMap<unknown>(contract => 'reason' in contract ? [contract.reason] : contract.command.validate(contract.descriptor.inputExample));
  expect(problems).toEqual([]);
});

async function setup(_required = {}, _optional = {}) {
  const f = fixture();
  const grant = await f.issue();
  const scopes = new Map<string, ReferenceScope>([['a', scope], ['next-turn', scope],
    ['b', { ...scope, conversationId: 'chat-b' }]]);
  const registrations = buildConversationReferenceTools({ references: f.references,
    scopeOfRun: ({ runId }) => scopes.get(runId) ?? null });
  const registry = createToolRegistry({});
  registrations.forEach(tool => registry.register(tool));
  const views = createRunToolViews({ localRegistry: registry, localExecutor: createToolExecutor({ registry }),
    catalogFor: ({ registry: runRegistry, scope: enabled }) => ({
      describe: ({ id }) => {
        const tool = runRegistry.list({}).find(tool => tool.id === id);
        return enabled && tool ? { ...tool, description: tool.description ?? '', source: 'host' } : null;
      },
      search: () => [],
    }),
  });
  for (const runId of scopes.keys()) await views.prepare({ runId, principal: { id: 'owner' }, scope: true });
  await views.prepare({ runId: 'hidden', principal: { id: 'owner' }, scope: false });
  const call = (runId: string, toolId: string, input: unknown = {}) => views.executor.execute({
    principal: { id: 'owner' }, run: { id: runId }, toolId, input,
  });
  return { ...f, grant, scopes, registrations, registry, views, call, citation: { grantId: grant.id, reference } };
}

it('delivers only read tools through the existing run catalog and resolves across turns of the same chat', async () => {
  const f = await setup();
  try {
    expect(f.registrations.map(tool => tool.descriptor.id)).toEqual(['chat_references_list', 'chat_reference_resolve']);
    expect(f.views.get({ runId: 'a' })!.catalog!.search({ query: 'conversation' }).map(hit => hit.id))
      .toEqual(['chat_references_list', 'chat_reference_resolve']);
    expect(await f.call('a', 'chat_references_list')).toMatchObject({ status: 'completed', output: { grants: [f.grant] } });
    for (const runId of ['a', 'next-turn']) {
      expect(await f.call(runId, 'chat_reference_resolve', f.citation))
        .toMatchObject({ status: 'completed', output: { status: 'resolved', citation: f.citation, source: { text: 'Review this content' } } });
    }
    expect(f.registrations.every(tool => tool.descriptor.readOnly && tool.descriptor.sideEffects === 'none')).toBe(true);
  } finally { await f.views.close({}); }
});

it('does not expand a captured run catalog or read content from another conversation', async () => {
  const f = await setup();
  try {
    expect(await f.call('b', 'chat_references_list')).toMatchObject({ status: 'completed', output: { grants: [] } });
    expect(await f.call('b', 'chat_reference_resolve', f.citation))
      .toMatchObject({ status: 'completed', output: { status: 'unavailable' } });
    await expect(f.call('hidden', 'chat_reference_resolve', f.citation)).rejects.toThrow('not available');
    expect(f.read).not.toHaveBeenCalled();
  } finally { await f.views.close({}); }
});

it('refuses a revoked citation even in a previously captured run view', async () => {
  const f = await setup();
  try {
    await f.references.revoke({ scope, grantId: f.grant.id });
    expect(await f.call('a', 'chat_reference_resolve', f.citation))
      .toMatchObject({ status: 'completed', output: { status: 'unavailable', citation: f.citation } });
    expect(f.read).not.toHaveBeenCalled();
  } finally { await f.views.close({}); }
});

it('fails closed for missing live scope and never accepts principal or conversation claims from tool input', async () => {
  const f = await setup();
  try {
    const forged = await f.call('b', 'chat_reference_resolve', { ...f.citation, scope });
    expect(forged).toMatchObject({ status: 'failed', errorKind: 'validation' });
    f.scopes.set('a', { ...scope, principalId: 'other' });
    expect(await f.call('a', 'chat_reference_resolve', f.citation)).toMatchObject({ status: 'denied' });
    f.scopes.delete('next-turn');
    expect(await f.call('next-turn', 'chat_references_list')).toMatchObject({ status: 'denied' });
    expect(f.read).not.toHaveBeenCalled();
  } finally { await f.views.close({}); }
});

it.each([
  {}, { grantId: 'grant-1', reference: { ...reference, kind: 'path' } },
  { grantId: 'grant-1', reference: { ...reference, revision: '' } },
  { grantId: 'grant-1', reference: { ...reference, path: '/private/file' } },
])('refuses malformed citation input without reading: %j', async input => {
  const f = await setup();
  try {
    expect(await f.call('a', 'chat_reference_resolve', input)).toMatchObject({ status: 'failed', errorKind: 'validation' });
    expect(f.read).not.toHaveBeenCalled();
  } finally { await f.views.close({}); }
});

it('withholds a pending read when the live run is rebound to a different conversation', async () => {
  const f = await setup();
  try {
    let finish!: (value: Awaited<ReturnType<typeof f.read>>) => void;
    let entered!: () => void;
    const reading = new Promise<void>(resolve => { entered = resolve; });
    f.read.mockImplementationOnce(() => { entered(); return new Promise<Awaited<ReturnType<typeof f.read>>>(resolve => { finish = resolve; }); });
    const pending = f.call('a', 'chat_reference_resolve', f.citation);
    await reading;
    f.scopes.set('a', { ...scope, conversationId: 'chat-b' });
    finish({ reference, title: 'Private', text: 'Withheld' });
    expect(await pending).toMatchObject({ status: 'failed', errorKind: 'validation' });
    expect((await pending).output).toBeUndefined();
  } finally { await f.views.close({}); }
});
