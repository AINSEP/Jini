import { expect, it, vi } from 'vitest';
import { buildDomainRegistrations } from '@jini-ai/core';
import { projectAgUiRegistration } from '../ag-ui.js';
import { projectWebMcpRegistration } from '../webmcp.js';

const id = 'content_draft_state';
const inputSchema = {
  type: 'object', properties: { id: { type: 'string' } },
  required: ['id'], additionalProperties: false,
};
const input = { id: 'entry-1' };

function bind(callerScope: 'host' | 'authenticated-frontend' = 'host') {
  const handler = vi.fn(async () => ({ draftRevision: 'draft-1' }));
  const registration = buildDomainRegistrations({
    domain: 'content', catalogModule: 'content/tools',
    catalog: new Map([[id, { name: id, description: 'Read draft state', sideEffects: 'none' as const,
      authorization: { permission: 'content.write' }, inputSchema, metadata: { callerScope } }]]),
    derivedRisk: new Map([[id, 'none']]), handlers: { [id]: handler },
  })[0]!;
  const invoke = vi.fn(async ({ toolId }: { toolId: string; input: unknown }) => {
    expect(toolId).toBe(id);
    return registration.handler({
      executionId: 'call', run: { id: 'run' }, principal: { id: 'editor' },
      input, signal: new AbortController().signal,
    });
  });
  return { registration, invoke, handler, admit: vi.fn(() => true) };
}

it('projects the same schema and dispatches both frontend calls to the registered handler', async () => {
  const binding = bind();
  const agUi = projectAgUiRegistration(binding);
  const web = projectWebMcpRegistration(binding);
  expect(agUi?.tool.parameters).toBe(inputSchema);
  expect(web?.inputSchema).toBe(inputSchema);
  await expect(agUi!.execute(input)).resolves.toEqual({ draftRevision: 'draft-1' });
  await expect(web!.execute(input)).resolves.toEqual({ draftRevision: 'draft-1' });
  expect(binding.invoke.mock.calls).toEqual([[{ toolId: id, input }], [{ toolId: id, input }]]);
  expect(binding.handler).toHaveBeenCalledTimes(2);
});

it('keeps a draft registration on an admitted authenticated frontend and refuses calls after revocation', async () => {
  const binding = bind('authenticated-frontend');
  const agUi = projectAgUiRegistration(binding)!;
  const web = projectWebMcpRegistration(binding)!;
  expect(agUi.tool.name).toBe(id);
  expect(web.name).toBe(id);
  await expect(agUi.execute(input)).resolves.toEqual({ draftRevision: 'draft-1' });
  await expect(web.execute(input)).resolves.toEqual({ draftRevision: 'draft-1' });
  const session = new AbortController();
  const scope = { authenticatedFrontend: session.signal };
  const projected = projectAgUiRegistration(binding, scope)!;
  await expect(projected.execute(input)).resolves.toEqual({ draftRevision: 'draft-1' });
  binding.invoke.mockClear();
  binding.admit.mockReturnValue(false);
  expect(projectAgUiRegistration(binding, scope)).toBeUndefined();
  await expect(projected.execute(input)).rejects.toThrow(/host denied tool 'content_draft_state'/);
  binding.admit.mockReturnValue(true);
  session.abort();
  expect(projectAgUiRegistration(binding, scope)).toBeUndefined();
  await expect(projected.execute(input)).rejects.toThrow(/authenticated frontend session has ended/);
  expect(binding.invoke).not.toHaveBeenCalled();
});

it('projects the authored purpose, usage notes, and keywords into WebMCP', () => {
  const binding = bind();
  const copy = { purpose: 'Inspect draft state.', usageNotes: 'Use the draft identifier.', keywords: 'manuscript revision' };
  const registration = { ...binding.registration, descriptor: { ...binding.registration.descriptor, ...copy } };
  expect(projectWebMcpRegistration({ ...binding, registration })).toMatchObject(copy);
});
