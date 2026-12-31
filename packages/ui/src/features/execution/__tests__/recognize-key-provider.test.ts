import { DEFAULT_PROVIDER_PRESETS } from '@jini-ai/integrations/media-providers/catalog';
import { describe, expect, it } from 'vitest';
import type { ProviderPreset } from '@jini-ai/core/contracts/execution';
import { recognizeKeyProvider } from '../rules.js';
import { syntheticKey } from './synthetic-key.js';

// Synthetic keys only: the right start, then filler, put together at run time.
const guessFor = (apiKey: string, presets: readonly ProviderPreset[] = DEFAULT_PROVIDER_PRESETS) =>
  recognizeKeyProvider({ apiKey, presets });
const recognisedId = (apiKey: string) => {
  const guess = guessFor(apiKey);
  return guess.kind === 'recognised' ? guess.preset.id : guess.kind;
};

describe('recognizeKeyProvider', () => {
  it('names the one provider each distinct key start belongs to', () => {
    expect(recognisedId(syntheticKey({ start: 'sk-', rest: 'ant-api03-' }))).toBe('anthropic');
    expect(recognisedId(syntheticKey({ start: 'sk-', rest: 'or-v1-' }))).toBe('openrouter');
    expect(recognisedId(`AIzaSy${'0'.repeat(33)}`)).toBe('google-gemini');
  });

  it('trims what was pasted before reading its start', () => {
    expect(recognisedId(`  ${syntheticKey({ start: 'sk-', rest: 'ant-api03-' })}\n`)).toBe('anthropic');
  });

  it('treats a plain sk- key as shared: several services use it, so the person must confirm', () => {
    const guess = guessFor(syntheticKey({ start: 'sk-', rest: 'proj-' }));
    expect(guess.kind).toBe('shared');
    expect(guess.kind === 'shared' ? guess.candidates.map((preset) => preset.id) : null).toEqual(['openai']);
  });

  it('reports an unknown start, and nothing typed, without guessing a provider', () => {
    expect(guessFor(`zz-${'0'.repeat(40)}`)).toEqual({ kind: 'unknown' });
    expect(guessFor('   ')).toEqual({ kind: 'empty' });
  });

  it('reads the starts from the catalog given, not from a built-in list', () => {
    const presets: ProviderPreset[] = [
      { id: 'one', title: 'One', protocol: 'openai', baseUrl: 'https://one.example.com', preferredModels: [], apiKeyPrefix: 'one-' },
      { id: 'two', title: 'Two', protocol: 'openai', baseUrl: 'https://two.example.com', preferredModels: [], apiKeyPrefix: 'one-two-' },
    ];
    const longer = guessFor('one-two-0000', presets);
    expect(longer.kind === 'recognised' ? longer.preset.id : longer.kind).toBe('two');
    expect(guessFor('one-0000', presets).kind).toBe('shared');
    expect(guessFor(syntheticKey({ start: 'sk-', rest: 'ant-', tailLength: 20 }), presets).kind).toBe('unknown');
  });

  it('offers every row when several share the prefix that fits, not only for plain sk-', () => {
    const presets: ProviderPreset[] = [
      { id: 'one', title: 'One', protocol: 'openai', baseUrl: 'https://one.example.com', preferredModels: [], apiKeyPrefix: 'ab-' },
      { id: 'two', title: 'Two', protocol: 'openai', baseUrl: 'https://two.example.com', preferredModels: [], apiKeyPrefix: 'ab-' },
      { id: 'three', title: 'Three', protocol: 'openai', baseUrl: 'https://three.example.com', preferredModels: [], apiKeyPrefix: 'cd-' },
    ];
    const guess = guessFor('ab-0000', presets);
    expect(guess.kind === 'shared' ? guess.candidates.map((preset) => preset.id) : guess.kind).toEqual(['one', 'two']);
  });
});
