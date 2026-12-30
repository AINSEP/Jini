import { expect, it } from 'vitest';
import { nextConfigForPresetSelect } from '../rules.js';
import type { ByokConfig, ProviderPreset } from '@jini-ai/core/contracts/execution';

const preset = (id: string): ProviderPreset => ({ id, title: id, protocol: 'openai', baseUrl: `https://${id}.test`, preferredModels: [] });
const config: ByokConfig = { protocol: 'openai', providerId: 'one', baseUrl: 'https://one.test', model: 'm', apiKey: '' };

it('does not turn a token limit the form never held into a cleared one', () => {
  const two = nextConfigForPresetSelect({ config, preset: preset('two') });
  expect(Object.hasOwn(two, 'maxTokens')).toBe(false);
  expect(Object.hasOwn(nextConfigForPresetSelect({ config: two, preset: preset('one') }), 'maxTokens')).toBe(false);
});

it('keeps each provider its own limit, including one the person cleared', () => {
  const two = nextConfigForPresetSelect({ config: { ...config, maxTokens: undefined }, preset: preset('two') });
  expect(Object.hasOwn(two, 'maxTokens')).toBe(false);
  const one = nextConfigForPresetSelect({ config: { ...two, maxTokens: 5 }, preset: preset('one') });
  expect(Object.hasOwn(one, 'maxTokens')).toBe(true);
  expect(one.maxTokens).toBeUndefined();
  expect(nextConfigForPresetSelect({ config: one, preset: preset('two') }).maxTokens).toBe(5);
});
