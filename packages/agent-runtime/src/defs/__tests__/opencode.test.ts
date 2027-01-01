import { isolatedOpenCodePermissions } from '../opencode/mcp-config.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentCapabilities } from '../../runtime-state.js';
import { opencodeAgentDef } from '../opencode/index.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';
import { strategiesForDef } from '../../runtime-strategies.js';
import { cliOutputDiscoveryDeps, discoverThenRefresh, discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';

afterEach(() => {
  agentCapabilities.delete('opencode');
});

it('holds OpenCode native deletes on the live transport', () => {
  expect(strategiesForDef({ def: opencodeAgentDef }).liveChatWire?.nativeDeleteApproval).toBe('live-only');
});

describe('opencodeAgentDef.buildArgs', () => {
  it('builds the base run/json argv with no capability flags, resume id, or model', () => {
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} })).toEqual(['run', '--format', 'json']);
  });

  it('defaults options and runtimeContext to {} when omitted entirely', () => {
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] })).toEqual(['run', '--format', 'json']);
  });

  it('defaults every optional argument when the second argument is omitted', () => {
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] })).toEqual(['run', '--format', 'json']);
  });

  it('honors host-scoped options.capabilities over an empty compatibility cache', () => {
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: { capabilities: { skipPermissions: true } } })).toEqual(['run', '--format', 'json', '--dangerously-skip-permissions']);
  });

  it('lets host-scoped options.capabilities withhold the flag the compatibility cache would grant', () => {
    agentCapabilities.set('opencode', { skipPermissions: true });
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: { capabilities: { skipPermissions: false } } })).toEqual(['run', '--format', 'json']);
  });

  it('adds the skip-permissions flag when the capability is recorded as enabled', () => {
    agentCapabilities.set('opencode', { skipPermissions: true });
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} })).toEqual([
      'run',
      '--format',
      'json',
      '--dangerously-skip-permissions',
    ]);
  });

  it('does not add the skip-permissions flag when permissionMode is "restricted", even if the CLI supports it', () => {
    agentCapabilities.set('opencode', { skipPermissions: true });
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { permissionMode: 'restricted' }, runtimeContext: {} })).toEqual([
      'run',
      '--format',
      'json',
    ]);
  });

  it('does not add the skip-permissions flag when the capability is recorded as disabled', () => {
    agentCapabilities.set('opencode', { skipPermissions: false });
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} })).toEqual(['run', '--format', 'json']);
  });

  it('does not add the skip-permissions flag when no capabilities were ever recorded for opencode', () => {
    expect(agentCapabilities.has('opencode')).toBe(false);
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} })).toEqual(['run', '--format', 'json']);
  });

  it('adds -s <id> when runtimeContext.resumeSessionId is a non-empty string', () => {
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { resumeSessionId: 'ses_123' } })).toEqual([
      'run',
      '--format',
      'json',
      '-s',
      'ses_123',
    ]);
  });

  it('omits -s when resumeSessionId is an empty string', () => {
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { resumeSessionId: '' } })).toEqual([
      'run',
      '--format',
      'json',
    ]);
  });

  it('omits -s when resumeSessionId is null', () => {
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { resumeSessionId: null } })).toEqual([
      'run',
      '--format',
      'json',
    ]);
  });

  it('omits -s when resumeSessionId is undefined', () => {
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} })).toEqual(['run', '--format', 'json']);
  });

  it('adds -m <model> when a non-default model is selected', () => {
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'openai/gpt-5' }, runtimeContext: {} })).toEqual([
      'run',
      '--format',
      'json',
      '-m',
      'openai/gpt-5',
    ]);
  });

  it('omits -m when the model is the literal string "default"', () => {
    expect(opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'default' }, runtimeContext: {} })).toEqual([
      'run',
      '--format',
      'json',
    ]);
  });

  it('composes all optional flags together in order', () => {
    agentCapabilities.set('opencode', { skipPermissions: true });
    const args = opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'openai/gpt-5' }, runtimeContext: { resumeSessionId: 'ses_abc' } }
    );
    expect(args).toEqual([
      'run',
      '--format',
      'json',
      '--dangerously-skip-permissions',
      '-s',
      'ses_abc',
      '-m',
      'openai/gpt-5',
    ]);
  });
});

describe('opencodeAgentDef shape', () => {
  it('declares the expected static metadata', () => {
    expect(opencodeAgentDef.id).toBe('opencode');
    expect(opencodeAgentDef.bin).toBe('opencode-cli');
    expect(opencodeAgentDef.fallbackBins).toEqual(['opencode']);
    // Previous expectations for the offline list.
    // Pins the Claude entry to the current generation (see `claude.ts`'s
    // `CLAUDE_FALLBACK_MODELS`, the source of truth for which Anthropic id is
    // current) so this fallback doesn't silently go stale the way
    // `claude-sonnet-4-5` did.

    expect(opencodeAgentDef.fallbackModels).toEqual([DEFAULT_MODEL_OPTION]);
    expect(opencodeAgentDef.promptViaStdin).toBe(true);
    expect(opencodeAgentDef.resumesSessionViaCli).toBe(true);
    expect(opencodeAgentDef.capturesSessionIdFromStream).toBe(true);
    expect(opencodeAgentDef.streamFormat).toBe('json-event-stream');
    expect(opencodeAgentDef.eventParser).toBe('opencode');
    expect(opencodeAgentDef.externalMcpInjection).toBe('opencode-env-content');
  });
});

describe('opencodeAgentDef.discoverModels', () => {
  it('reports no models while the CLI is offline, and keeps the last listing once it has one', async () => {
    const cold = await opencodeAgentDef.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
    expect(cold.freshness).toBe('offline-fallback');
    expect(cold.models).toEqual([]);
    const deps = cliOutputDiscoveryDeps({ stdout: 'anthropic/claude-sonnet-5\ngoogle/gemini-2.5-pro\n' });
    const { second } = await discoverThenRefresh({ def: opencodeAgentDef, deps });
    expect(second.freshness).toBe('stale');
    expect(second.models.map((model) => model.id)).toEqual(['anthropic/claude-sonnet-5', 'google/gemini-2.5-pro']);
  });

  it('uses the CLI metadata when it reports rates and classifies unknown pricing', async () => {
    const entries = [
      ['provider/paid', { cost: { input: 0.5, output: 2 } }],
      ['provider/free-name', {}],
      ['provider/unpriced', { cost: { input: 0, output: 0 } }],
    ] as const;
    const stdout = entries.map(([id, metadata]) => `${id}\n${JSON.stringify(metadata, null, 2)}`).join('\r\n');
    const deps = offlineDiscoveryDeps();
    const listing = vi.fn(async () => ({ stdout, stderr: '' }));
    deps.process.run = listing;
    const catalog = await opencodeAgentDef.discoverModels({ context: discoveryContext }, { deps });
    expect(listing).toHaveBeenLastCalledWith(expect.objectContaining({ args: ['models', '--verbose'] }));
    expect(catalog.models).toEqual([
      { id: 'provider/paid', label: 'provider/paid', pricing: 'paid', identityKind: 'concrete', cost: { input: 0.5, output: 2 } },
      { id: 'provider/free-name', label: 'provider/free-name', pricing: 'unknown', identityKind: 'concrete' },
      { id: 'provider/unpriced', label: 'provider/unpriced', pricing: 'unknown', identityKind: 'concrete' },
    ]);
  });

  it('parses `opencode models` output through the def\'s own listModels parser', async () => {
    const deps = offlineDiscoveryDeps();
    deps.process.run = async ({ args }) => {
      if (args.includes('--verbose')) throw new Error('Unknown argument: verbose');
      return { stdout: 'provider/a\nprovider/a\nprovider/b\n', stderr: '' };
    };
    const catalog = await opencodeAgentDef.discoverModels({ context: discoveryContext }, { deps });
    expect(catalog.freshness).toBe('fresh');
    expect(catalog.models.map((model) => model.id)).toEqual(['provider/a', 'provider/b']);
  });
});

it('honors restricted OpenCode allow-lists while explicit capability denies win', () => {
  expect(isolatedOpenCodePermissions({
    allowedTools: ['read', 'bash', 'edit', '*', 'web*'],
    nativeCapabilities: { shell: false, fileWrite: false, web: false },
  })).toEqual({
    '*': 'deny', 'jini_*': 'allow', read: 'allow', bash: 'deny',
    edit: 'deny', write: 'deny', patch: 'deny', apply_patch: 'deny', webfetch: 'deny', websearch: 'deny',
  });
});

describe('opencode permission flag', () => {
  const args = (capabilities: Record<string, boolean>, permissionMode?: 'restricted') =>
    opencodeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: { capabilities, ...(permissionMode ? { permissionMode } : {}) } }).slice(3);

  it('passes whichever flag the build offers, and neither when restricted', () => {
    expect(args({ autoApprove: true, skipPermissions: false })).toEqual(['--auto']);
    expect(args({ autoApprove: false, skipPermissions: true })).toEqual(['--dangerously-skip-permissions']);
    expect(args({ autoApprove: true, skipPermissions: true }, 'restricted')).toEqual([]);
  });
});
