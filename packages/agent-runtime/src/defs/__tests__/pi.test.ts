import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeModelOption } from '@jini-ai/core/contracts/agents';

const mockState = vi.hoisted(() => ({
  execImpl: async (
    _bin: string,
    _args: string[],
    _opts?: unknown,
  ): Promise<{ stdout: string; stderr: string }> => ({ stdout: '', stderr: '' }),
  execCalls: [] as Array<{ bin: string; args: string[]; opts?: unknown }>,
  parseImpl: undefined as ((stdout: unknown) => RuntimeModelOption[] | null) | undefined,
}));

vi.mock('../../invocation.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../invocation.js')>();
  return { ...actual, execAgentFile: ({ command: bin, args }: Parameters<typeof actual.execAgentFile>[0], { options: opts }: NonNullable<Parameters<typeof actual.execAgentFile>[1]> = {}) => {
    mockState.execCalls.push({ bin, args, opts });
    return mockState.execImpl(bin, args, opts);
  } };
});
vi.mock('../../pi-models.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../pi-models.js')>();
  return { ...actual, parsePiModels: ({ stdout }: Parameters<typeof actual.parsePiModels>[0]) =>
    mockState.parseImpl ? mockState.parseImpl(stdout) : actual.parsePiModels({ stdout }) };
});

import { piAgentDef } from '../pi/index.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';
import { parsePiRpcMetadata } from '../../model-discovery-adapters.js';
import { discoverThenRefresh, discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';

afterEach(() => {
  mockState.execCalls = [];
  mockState.execImpl = async () => ({ stdout: '', stderr: '' });
  mockState.parseImpl = undefined;
});

describe('piAgentDef.fetchModels', () => {
  it('reads --list-models from stderr and parses it into model options', async () => {
    mockState.execImpl = async () => ({
      stdout: '',
      stderr: 'provider\tmodel\nanthropic\tclaude-sonnet-4-5',
    });
    const models = await piAgentDef.fetchModels!({ resolvedBin: 'pi', env: { FOO: 'bar' } });
    expect(mockState.execCalls).toHaveLength(1);
    expect(mockState.execCalls[0]).toMatchObject({ bin: 'pi', args: ['--list-models'] });
    expect((mockState.execCalls[0]!.opts as Record<string, unknown>).env).toEqual({ FOO: 'bar' });
    expect(models).toEqual([
      DEFAULT_MODEL_OPTION,
      { id: 'anthropic/claude-sonnet-4-5', label: 'anthropic/claude-sonnet-4-5' },
    ]);
  });

  it('returns null when parsePiModels finds no usable rows (empty stderr)', async () => {
    mockState.execImpl = async () => ({ stdout: '', stderr: '' });
    const models = await piAgentDef.fetchModels!({ resolvedBin: 'pi', env: {} });
    expect(models).toBeNull();
  });

  it('returns null when parsePiModels returns an empty (non-null) array', async () => {
    // Forces the `parsed.length === 0` disjunct directly, since the real
    // parsePiModels never actually returns a non-null empty array (it
    // returns null instead) — this exercises the defensive branch as
    // written without relying on an otherwise-unreachable real parse result.
    mockState.parseImpl = () => [];
    mockState.execImpl = async () => ({ stdout: '', stderr: 'anything' });
    const models = await piAgentDef.fetchModels!({ resolvedBin: 'pi', env: {} });
    expect(models).toBeNull();
  });

  it('returns null when execAgentFile rejects (binary missing, timeout, etc.)', async () => {
    mockState.execImpl = async () => {
      throw new Error('spawn pi ENOENT');
    };
    const models = await piAgentDef.fetchModels!({ resolvedBin: 'pi', env: {} });
    expect(models).toBeNull();
  });
});

describe('piAgentDef.buildArgs', () => {
  it('builds the base rpc-mode argv with no model/reasoning/extra dirs', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} })).toEqual(['--mode', 'rpc', '--thinking', 'medium']);
  });

  it('defaults extraAllowedDirs/options/runtimeContext when omitted', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] })).toEqual(['--mode', 'rpc', '--thinking', 'medium']);
  });

  it('adds --model when a non-default model is selected', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'anthropic/claude-sonnet-4-5' }, runtimeContext: {} })).toEqual([
      '--mode',
      'rpc',
      '--model',
      'anthropic/claude-sonnet-4-5',
      '--thinking',
      'medium',
    ]);
  });

  it('omits --model when the model is the literal string "default"', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'default' }, runtimeContext: {} })).toEqual(['--mode', 'rpc', '--thinking', 'medium']);
  });

  it('passes the selected picker level to --thinking', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { reasoning: 'high' }, runtimeContext: {} })).toEqual([
      '--mode',
      'rpc',
      '--thinking',
      'high',
    ]);
  });

  // pi's own DEFAULT_THINKING_LEVEL is "medium": a legacy saved value names the level the run got
  // when --thinking used to be omitted, instead of leaving pi's config to decide.
  it.each(['default', 'max', 'off', 'minimal', ''])('passes pi\'s default --thinking medium for the legacy or empty level %j', (reasoning) => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { reasoning }, runtimeContext: {} })).toEqual(['--mode', 'rpc', '--thinking', 'medium']);
  });

  it('adds --append-system-prompt for each absolute extraAllowedDirs entry, filtering relative/non-string ones', () => {
    const args = piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: ['/abs/one', 'relative/two', 123 as unknown as string, '/abs/three'], options: {}, runtimeContext: {} }
    );
    expect(args).toEqual([
      '--mode',
      'rpc',
      '--thinking',
      'medium',
      '--append-system-prompt',
      '/abs/one',
      '--append-system-prompt',
      '/abs/three',
    ]);
  });

  it('treats an omitted extraAllowedDirs as empty (parameter default)', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: {}, runtimeContext: {} })).toEqual(['--mode', 'rpc', '--thinking', 'medium']);
  });

  it('treats an explicit null extraAllowedDirs as empty (the `|| []` fallback, not the parameter default)', () => {
    expect(piAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: null as unknown as string[], options: {}, runtimeContext: {} })).toEqual(['--mode', 'rpc', '--thinking', 'medium']);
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
    // Previous expectations for the offline list.
    // Pins both Claude entries to the current generation (see `claude.ts`'s
    // `CLAUDE_FALLBACK_MODELS`, the source of truth for which Anthropic ids
    // are current) so this fallback doesn't silently go stale the way
    // `claude-sonnet-4-5`/`claude-opus-4-5` did.

    expect(piAgentDef.fallbackModels).toEqual([DEFAULT_MODEL_OPTION]);
    expect(piAgentDef.reasoningOptions?.map((option) => option.id)).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(piAgentDef.reasoningOptions?.map((option) => option.label)).toEqual(['Low', 'Medium', 'High', 'XHigh']);
    expect(piAgentDef.defaultReasoning).toBe('medium');
    expect(piAgentDef.promptViaStdin).toBe(true);
    expect(piAgentDef.streamFormat).toBe('pi-rpc');
    expect(piAgentDef.imageDelivery).toBe('native');
  });
});

describe('piAgentDef.discoverModels', () => {
  it('reports no models while pi is offline, and keeps the last RPC listing once it has one', async () => {
    const cold = await piAgentDef.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
    expect(cold.freshness).toBe('offline-fallback');
    expect(cold.models).toEqual([]);
    const stdout = JSON.stringify({ type: 'response', command: 'get_available_models', success: true,
      data: { models: [{ provider: 'anthropic', id: 'claude-sonnet-5' }, { provider: 'google', id: 'gemini-2.5-pro' }] } });
    const rpc = { probe: async () => parsePiRpcMetadata({ stdout }) };
    const { second } = await discoverThenRefresh({ def: piAgentDef, deps: { ...offlineDiscoveryDeps(), rpc } });
    expect(second.freshness).toBe('stale');
    expect(second.models.map((model) => model.id)).toEqual(['anthropic/claude-sonnet-5', 'google/gemini-2.5-pro']);
  });
});
