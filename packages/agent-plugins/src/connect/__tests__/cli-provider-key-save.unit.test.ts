/** The CLI provider key card: ids only from the model, the key only from the person. The card below stands
 * in for the secret card's lifecycle: prepare, form, the person's submission, save, result. All values fake. */
import { expect, it, vi } from 'vitest';
import type { ToolExecutionContext } from '@jini-ai/core';
import type { SurfaceCardSecretSpec, SurfaceCardsPort } from '@jini-ai/core/contracts/cards';
import { createCliProviderKeySaveAdapter, type CliProviderKeySaveDeps } from '../cli-provider-key-save.js';
import { createCredentialSaveTools, type CredentialSaveAdapters } from '../credential-save-tool.js';

const pasted = 'fake-pasted-key-000';
const clis = [
  { id: 'opencode', name: 'OpenCode', providerKeys: [{ providerId: 'google', envName: 'GOOGLE_GENERATIVE_AI_API_KEY', label: 'Google Gemini', helpUrl: 'https://example.test/key' }] },
  { id: 'other', name: 'Other CLI' },
];

function setup({ submit = `  ${pasted}\n`, save = vi.fn(async () => {}) }: { submit?: string; save?: CliProviderKeySaveDeps['save'] } = {}) {
  const shown: unknown[] = [];
  const defineSecretCardTool = ((spec: SurfaceCardSecretSpec<unknown, unknown, unknown>, options: { safeError: (error: unknown) => string | undefined }) => ({
    handler: () => async (ctx: ToolExecutionContext) => {
      const prep = await spec.prepare({ ctx });
      shown.push(spec.form({ prep }));
      const run = await spec.save({ values: { key: submit }, prep, signal: ctx.signal })
        .then(saved => ({ status: 'saved' as const, saved }), (error: unknown) => ({ status: 'failed' as const, safeMessage: options.safeError(error) ?? 'Saving failed.' }));
      shown.push(spec.outcome({ prep, run }));
      return spec.result({ prep, run });
    },
  })) as unknown as SurfaceCardsPort['defineSecretCardTool'];
  const authorize = vi.fn(async () => {});
  const cliProviderKey = createCliProviderKeySaveAdapter({
    toolId: 'credential_save', app: {} as CliProviderKeySaveDeps['app'], cards: { defineSecretCardTool }, clis: () => clis, authorize, save,
    surfaceExchanges: { open: vi.fn() }, askThenReport: vi.fn(),
  } as unknown as CliProviderKeySaveDeps);
  const registration = createCredentialSaveTools({
    toolId: 'credential_save', categories: ['general'], catalogModule: 'test', messages: { description: 'Save a key.', oauthRefusal: 'Sign in.' },
    metadata: { credential_save: { capability: 'write', consent: 'not-required' } } as never,
  }).buildCredentialSaveRegistrations({ adapters: { cliProviderKey } as CredentialSaveAdapters })[0]!;
  const call = (input: Record<string, unknown>) => registration.handler({ input, principal: { id: 'owner' }, signal: new AbortController().signal } as unknown as ToolExecutionContext, {});
  return { call, save, shown, authorize };
}

it('saves the pasted key for the named CLI without it appearing in input, result or card', async () => {
  const { call, save, shown, authorize } = setup();
  const result = await call({ kind: 'cli-provider-key', target: 'opencode/google' });
  expect(result).toEqual({ saved: true, agentId: 'opencode', providerId: 'google' });
  expect(save).toHaveBeenCalledExactlyOnceWith({ agentId: 'opencode', providerId: 'google', envName: 'GOOGLE_GENERATIVE_AI_API_KEY', value: pasted, principalId: 'owner' });
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(shown)).toContain('OpenCode, and the commands it runs, can read this key.');
  expect(JSON.stringify([result, shown])).not.toContain(pasted);
});

it.each(['opencode/openai', 'other/google', 'opencode', undefined])('lists the valid targets for %s', async target => {
  const { call, save } = setup();
  await expect(call({ kind: 'cli-provider-key', ...(target ? { target } : {}) })).rejects.toThrow('Valid targets: opencode/google.');
  expect(save).not.toHaveBeenCalled();
});

it('refuses a key in the model input and never echoes it', async () => {
  const { call } = setup();
  const error = await call({ kind: 'cli-provider-key', target: 'opencode/google', key: pasted }).catch((caught: Error) => caught);
  expect((error as Error).message).toContain('rejects field "key"');
  expect((error as Error).message).not.toContain(pasted);
});

it.each([
  ['a key on two lines', { submit: `${pasted}\nmore` }],
  ['a store that fails', { save: async () => { throw new Error(`disk full near ${pasted}`); } }],
])('reports %s without the key', async (_name, options) => {
  const { call, shown } = setup(options);
  const result = await call({ kind: 'cli-provider-key', target: 'opencode/google' });
  expect(result).toMatchObject({ saved: false, reason: 'error' });
  expect(JSON.stringify([result, shown])).not.toContain(pasted);
});
