import { expect, it } from 'vitest';
import type { FormCollectionPlan, FormCollectionProvider, FormProviderDescription, FormProviderSelection } from '@jini-ai/core/contracts/forms';
import { createFormCollectionRegistry, describeFormCollectionProviders, resolveFormCollectionPlan, validateFormProviderSelection } from '../form-collection.js';

const description = {
  label: 'Remote inbox', answers: 'Remote answers', validation: 'Remote validation',
  frameOrigins: ['https://receiver.example'], fields: [{ key: 'endpoint', label: 'Endpoint', type: 'url' as const, helpText: 'Public URL' }],
  helpText: 'Configure the inbox',
};

it.each([null, {}, { plan: 'not callable' }])('refuses invalid collection provider %j without changing the built-in registry', provider => {
  const providers = createFormCollectionRegistry({});
  expect(providers.contribute({ pluginId: 'remote', definition: { id: 'remote', provider: provider as unknown as FormCollectionProvider } })).toBe(false);
  expect(providers.refusals()).toEqual([{ code: 'invalid_provider', pluginId: 'remote', providerId: 'remote', message: "form_collection provider 'remote' is invalid: missing collection plan" }]);
  expect(providers.list().map(row => row.id)).toEqual(['builtin']);
});

it.each([
  { ...description, label: 3 }, { ...description, answers: null }, { ...description, validation: false },
  { ...description, helpText: 3 }, { ...description, frameOrigins: null }, { ...description, fields: {} },
  { ...description, frameOrigins: [3] }, { ...description, fields: [null] },
  { ...description, fields: [{ key: 3, label: 'Endpoint', type: 'url' }] },
  { ...description, fields: [{ key: 'endpoint', label: null, type: 'url' }] },
  { ...description, fields: [{ key: 'endpoint', label: 'Endpoint', type: 'password' }] },
  { ...description, fields: [{ key: 'endpoint', label: 'Endpoint', type: 'text', helpText: 3 }] },
])('keeps malformed plugin settings unavailable: %j', malformed => {
  const providers = createFormCollectionRegistry({});
  // Trusted plugin metadata is a runtime boundary even when its TypeScript declaration lies.
  providers.contribute({ pluginId: 'remote', definition: { id: 'remote', provider: {
    plan: () => ({ kind: 'unavailable', code: 'provider_unavailable', message: 'Configure me' }),
    describe: () => malformed as unknown as Omit<FormProviderDescription, 'id' | 'available'>,
  } } });
  expect(describeFormCollectionProviders({ providers }).find(row => row.id === 'remote')).toEqual({
    id: 'remote', label: 'remote', available: false, fields: [], answers: '', validation: '', frameOrigins: [],
    message: 'This form provider’s settings are unavailable because its plugin is disabled or unavailable. Enable it in Plugins, or choose another form provider. Your saved selection has been kept.',
  });
});

it('passes public config to a plugin and refuses a missing runtime plan without falling back', () => {
  const providers = createFormCollectionRegistry({});
  const inputs: unknown[] = [];
  providers.contribute({ pluginId: 'remote', definition: { id: 'remote', provider: {
    plan: input => { inputs.push(input); return undefined as unknown as FormCollectionPlan; },
  } } });
  expect(resolveFormCollectionPlan({ providers, definition: { slug: 'ask', provider: { id: 'remote', config: { endpoint: 'https://receiver.example' } } } }))
    .toEqual({ kind: 'unavailable', code: 'provider_unavailable', message: 'This form cannot send answers because its remote form provider is unavailable.' });
  expect(inputs).toEqual([{ slug: 'ask', config: { endpoint: 'https://receiver.example' } }]);
  expect(resolveFormCollectionPlan({ providers, definition: { slug: 'ask us' } })).toMatchObject({ kind: 'post', action: '/forms/ask%20us/submit', external: false });
});

it.each([null, { id: 3, config: {} }, { id: 'Bad-id', config: {} }])('rejects malformed provider identity %j', selection => {
  expect(() => validateFormProviderSelection({ selection: selection as unknown as FormProviderSelection }))
    .toThrow('Form provider must have a valid provider id.');
});

it.each([null, [], 'text', 3])('rejects a non-object public configuration %j', config => {
  expect(() => validateFormProviderSelection({ selection: { id: 'remote', config } as unknown as FormProviderSelection }))
    .toThrow('Form provider needs a public configuration object.');
});

it.each([{ secret: 'private' }, { endpoint: 3 }, { password: 'private' }, { apiKey: 'private' }, { token: 'private' }])('rejects secret or non-text public configuration %j', config => {
  expect(() => validateFormProviderSelection({ selection: { id: 'remote', config } as unknown as FormProviderSelection }))
    .toThrow('Form provider configuration contains a secret or a non-text value. Store only public form configuration.');
});

it('accepts public text config and enforces the serialized two KiB boundary', () => {
  const config = { endpoint: 'https://receiver.example', label: 'Contact' };
  expect(validateFormProviderSelection({ selection: { id: 'remote', config } })).toBeUndefined();
  expect(config).toEqual({ endpoint: 'https://receiver.example', label: 'Contact' });
  expect(() => validateFormProviderSelection({ selection: { id: 'remote', config: { endpoint: 'x'.repeat(2048) } } }))
    .toThrow('Form provider configuration must not exceed 2 KiB.');
});
