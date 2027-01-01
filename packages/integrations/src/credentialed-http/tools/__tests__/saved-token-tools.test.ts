import { expect, it, vi } from 'vitest';
import { createSavedTokenTools } from '../saved-token-tools.js';
import { ctx, makeCards, row, wire } from './tool-registrations.fixture.js';

const token = 'fixture-private-token';
function setup() {
  const host = wire();
  const save = vi.fn(async (_input: unknown) => {});
  const { cards, seen } = makeCards({ status: 'submit', values: { token } });
  const tools = createSavedTokenTools({
    ...host.routeDeps, store: { list: async () => [{ ...row, token }], save },
    credentialedRequest: host.credentialedRequest,
    cards: { ...cards, surfaceExchanges: {} as never, askHuman: host.operations.approval.askHuman },
  });
  return { save, seen, host, run: (id: string, input: unknown) => tools.find(t => t.descriptor.id === id)!.handler(ctx(input)) };
}

it('keeps submitted values, store extras and hints out of tool results', async () => {
  const { run, save, seen } = setup();
  const listed = await run('token_list', {});
  expect(JSON.stringify(listed)).not.toContain(token);
  expect(JSON.stringify(listed)).not.toContain('tokenHint');
  expect(await run('token_save', { label: row.label })).toEqual({ saved: true });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ label: row.label, token }));
  expect(JSON.stringify(seen)).not.toContain(token);
  expect(seen.forms[0]).toMatchObject({ fields: [{ secret: true }] });
});

it('rejects model-supplied tokens and hides storage failures', async () => {
  const { run, save, seen } = setup();
  await expect(run('token_save', { label: row.label, token })).rejects.toThrow('only the label');
  expect(save).not.toHaveBeenCalled();
  save.mockRejectedValueOnce(new Error(token));
  expect(await run('token_save', { label: row.label })).toEqual({ saved: false });
  expect(JSON.stringify(seen)).not.toContain(token);
});

it('runs verification and requests through the authorized credential port', async () => {
  const { host, run } = setup();
  await run('token_verify', { label: row.label });
  await run('token_request', { label: row.label, method: 'GET', url: row.baseUrl });
  expect(host.permissions).toEqual(['credentials.read', 'credentials.write']);
  expect(host.credentialedRequest.request).toHaveBeenCalledOnce();
  expect(host.credentialedRequest.verify).toHaveBeenCalledOnce();
});
