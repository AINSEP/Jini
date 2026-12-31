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

function setup({ removal, submit = `  ${pasted}\n`, save = vi.fn(async () => {}), values, clis: available = clis }: {
  removal?: CliProviderKeySaveDeps['removal']; submit?: string; save?: CliProviderKeySaveDeps['save']; values?: Record<string, string>; clis?: readonly unknown[];
} = {}) {
  const shown: unknown[] = [];
  const defineSecretCardTool = ((spec: SurfaceCardSecretSpec<unknown, unknown, unknown>, options: { safeError: (error: unknown) => string | undefined }) => ({
    handler: () => async (ctx: ToolExecutionContext) => {
      const prep = await spec.prepare({ ctx });
      shown.push(spec.form({ prep }));
      const run = await spec.save({ values: values ?? { key: submit }, prep, signal: ctx.signal })
        .then(saved => ({ status: 'saved' as const, saved }), (error: unknown) => ({ status: 'failed' as const, safeMessage: options.safeError(error) ?? 'Saving failed.' }));
      shown.push(spec.outcome({ prep, run }));
      return spec.result({ prep, run });
    },
  })) as unknown as SurfaceCardsPort['defineSecretCardTool'];
  const authorize = vi.fn(async () => {});
  const cliProviderKey = createCliProviderKeySaveAdapter({
    removal, toolId: 'credential_save', app: {} as CliProviderKeySaveDeps['app'], cards: { defineSecretCardTool }, clis: () => available as typeof clis, authorize, save,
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
  expect(JSON.stringify(shown)).toContain('OpenCode and the commands it runs can read this key.');
  expect(shown[0]).toMatchObject({
    title: 'Save your Google Gemini key for OpenCode',
    details: [{ label: 'Get a key', value: 'https://example.test/key', format: 'link' }],
  });
  expect(JSON.stringify([result, shown])).not.toContain(pasted);
});

it('labels a documentation address as docs and shows no row without an address', async () => {
  const provider = { ...clis[0]!.providerKeys![0]!, helpUrl: 'https://example.test/docs', helpKind: 'docs' };
  const docs = setup({ clis: [{ ...clis[0], providerKeys: [provider] }] });
  await docs.call({ kind: 'cli-provider-key', target: 'opencode/google' });
  expect(docs.shown[0]).toMatchObject({ details: [{ label: 'Provider docs', value: 'https://example.test/docs', format: 'link' }] });
  const none = setup({ clis: [{ ...clis[0], providerKeys: [{ ...provider, helpUrl: '' }] }] });
  await none.call({ kind: 'cli-provider-key', target: 'opencode/google' });
  expect(none.shown[0]).toMatchObject({ details: [] });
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

const cloud = {
  providerId: 'cloud', envName: 'CLOUD_TOKEN', label: 'Cloud', helpUrl: '',
  fields: [
    { envName: 'CLOUD_TOKEN', label: 'Token', secret: true, required: false },
    { envName: 'CLOUD_KEY_ID', label: 'Key ID', secret: true, required: false },
    { envName: 'CLOUD_REGION', label: 'Region', secret: false, required: false },
  ],
  requiredOneOf: [['CLOUD_TOKEN'], ['CLOUD_KEY_ID']],
};
const many = [cloud, ...Array.from({ length: 330 }, (_, index) => ({ providerId: `vendor-${index}`, envName: `VENDOR_${index}_API_KEY`, label: `Vendor ${index}`, helpUrl: '' }))];
const manyClis = [{ id: 'opencode', name: 'OpenCode', providerKeys: many }, { id: 'opencode-acp', name: 'OpenCode ACP', providerKeys: many }];

it('saves each filled field of a provider with several, and marks only secrets as secret', async () => {
  const { call, save, shown } = setup({ clis: manyClis, values: { CLOUD_TOKEN: ` ${pasted} `, CLOUD_REGION: 'eu-west-1', CLOUD_KEY_ID: '' } });
  const result = await call({ kind: 'cli-provider-key', target: 'opencode/cloud' });
  expect(result).toEqual({ saved: true, agentId: 'opencode', providerId: 'cloud' });
  expect(vi.mocked(save).mock.calls.map(([value]) => [value.envName, value.value])).toEqual([['CLOUD_TOKEN', pasted], ['CLOUD_REGION', 'eu-west-1']]);
  expect((shown[0] as { fields: unknown[] }).fields).toEqual([
    { kind: 'string', name: 'CLOUD_TOKEN', label: 'Token (optional)', required: false, secret: true },
    { kind: 'string', name: 'CLOUD_KEY_ID', label: 'Key ID (optional)', required: false, secret: true },
    { kind: 'string', name: 'CLOUD_REGION', label: 'Region (optional)', required: false },
  ]);
  expect(JSON.stringify([result, shown])).not.toContain(pasted);
});

it('saves nothing when no alternative is filled in', async () => {
  const { call, save } = setup({ clis: manyClis, values: { CLOUD_REGION: 'eu-west-1' } });
  const result = await call({ kind: 'cli-provider-key', target: 'opencode/cloud' });
  expect(result).toEqual({ saved: false, reason: 'error', message: 'Fill in Token, or Key ID.' });
  expect(save).not.toHaveBeenCalled();
});

it.each([
  ['vendor 33', 'opencode/vendor-33 (Vendor 33)'],
  ['opencode/Vendor 33', 'opencode/vendor-33 (Vendor 33)'],
  ['opencode-acp/Vendor 33', 'opencode-acp/vendor-33 (Vendor 33)'],
  [undefined, 'and 323 more'],
  ['nothing-like-this', 'No provider matches'],
])('looks %s up without listing every provider', async (target, expected) => {
  const { call } = setup({ clis: manyClis });
  const error = await call({ kind: 'cli-provider-key', ...(target ? { target } : {}) }).catch((caught: Error) => caught);
  expect((error as Error).message).toContain(expected);
  expect((error as Error).message.length).toBeLessThan(600);
});

it('removes all saved fields for the owner without requesting a replacement', async () => {
  const remove = vi.fn(async () => {});
  const { call, shown, authorize, save } = setup({ removal: { ownerPrincipalId: 'owner', remove } });
  const input = { kind: 'cli-provider-key', target: 'opencode/google', action: 'delete' };
  expect(await call(input)).toEqual({ deleted: true, agentId: 'opencode', providerId: 'google' });
  expect(authorize).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledExactlyOnceWith({
    agentId: 'opencode', providerId: 'google', envNames: ['GOOGLE_GENERATIVE_AI_API_KEY'], principalId: 'owner',
  });
  expect(shown).toEqual([]);
  expect(save).not.toHaveBeenCalled();
  await expect(setup({ removal: { ownerPrincipalId: 'someone-else', remove } }).call(input)).rejects.toThrow(/owner/);
  await expect(setup().call(input)).rejects.toThrow(/unavailable/);
  expect(remove).toHaveBeenCalledOnce();
});
