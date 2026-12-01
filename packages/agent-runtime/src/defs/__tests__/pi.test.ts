import { describe, expect, it } from 'vitest';
import { piAgentDef } from '../pi/index.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';
import { discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';

describe('piAgentDef.buildArgs', () => {
  it('builds the base rpc-mode argv with no model/reasoning/extra dirs', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} })).toEqual(['--mode', 'rpc']);
  });

  it('defaults extraAllowedDirs/options/runtimeContext when omitted', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] })).toEqual(['--mode', 'rpc']);
  });

  it('adds --model when a non-default model is selected', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'anthropic/claude-sonnet-4-5' }, runtimeContext: {} })).toEqual([
      '--mode',
      'rpc',
      '--model',
      'anthropic/claude-sonnet-4-5',
    ]);
  });

  it('omits --model when the model is the literal string "default"', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'default' }, runtimeContext: {} })).toEqual(['--mode', 'rpc']);
  });

  it('adds --thinking when reasoning is set and not "default"', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { reasoning: 'high' }, runtimeContext: {} })).toEqual([
      '--mode',
      'rpc',
      '--thinking',
      'high',
    ]);
  });

  it('omits --thinking when reasoning is the literal string "default"', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { reasoning: 'default' }, runtimeContext: {} })).toEqual(['--mode', 'rpc']);
  });

  it('adds --append-system-prompt for each absolute extraAllowedDirs entry, filtering relative/non-string ones', () => {
    const args = piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: ['/abs/one', 'relative/two', 123 as unknown as string, '/abs/three'], options: {}, runtimeContext: {} }
    );
    expect(args).toEqual([
      '--mode',
      'rpc',
      '--append-system-prompt',
      '/abs/one',
      '--append-system-prompt',
      '/abs/three',
    ]);
  });

  it('treats an omitted extraAllowedDirs as empty (parameter default)', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: {}, runtimeContext: {} })).toEqual(['--mode', 'rpc']);
  });

  it('treats an explicit null extraAllowedDirs as empty (the `|| []` fallback, not the parameter default)', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: null as unknown as string[], options: {}, runtimeContext: {} })).toEqual(['--mode', 'rpc']);
  });

  it('composes model, reasoning, and extra dirs together', () => {
    const args = piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: ['/extra'], options: { model: 'openai/gpt-5', reasoning: 'medium' }, runtimeContext: {} }
    );
    expect(args).toEqual([
      '--mode',
      'rpc',
      '--model',
      'openai/gpt-5',
      '--thinking',
      'medium',
      '--append-system-prompt',
      '/extra',
    ]);
  });
});

describe('piAgentDef shape', () => {
  it('declares the expected static metadata', () => {
    expect(piAgentDef.id).toBe('pi');
    expect(piAgentDef.bin).toBe('pi');
    expect(piAgentDef.versionProbeTimeoutMs).toBe(15_000);
    expect(piAgentDef.fallbackModels).toContainEqual(DEFAULT_MODEL_OPTION);
    // Pins both Claude entries to the current generation (see `claude.ts`'s
    // `CLAUDE_FALLBACK_MODELS`, the source of truth for which Anthropic ids
    // are current) so this fallback doesn't silently go stale the way
    // `claude-sonnet-4-5`/`claude-opus-4-5` did.
    expect(piAgentDef.fallbackModels.map((m) => m.id)).toEqual(
      expect.arrayContaining(['anthropic/claude-sonnet-5', 'anthropic/claude-opus-5']),
    );
    expect(piAgentDef.reasoningOptions?.length).toBeGreaterThan(0);
    expect(piAgentDef.promptViaStdin).toBe(true);
    expect(piAgentDef.streamFormat).toBe('pi-rpc');
    expect(piAgentDef.imageDelivery).toBe('native');
  });
});

describe('piAgentDef.discoverModels', () => {
  it('falls back to the def\'s fallbackModels (minus the synthetic default) when pi is offline', async () => {
    const catalog = await piAgentDef.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
    expect(catalog.freshness).toBe('offline-fallback');
    expect(catalog.models.map((model) => model.id)).toEqual(['anthropic/claude-sonnet-5', 'anthropic/claude-opus-5', 'openai/gpt-5', 'openai/gpt-5.6-terra', 'google/gemini-2.5-pro', 'google/gemini-2.5-flash']);
  });
});
