import { afterEach, describe, expect, it } from 'vitest';
import { agentCapabilities } from '../../runtime-state.js';
import { cursorAgentDef, parseCursorAgentModels } from '../cursor-agent/index.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';
import { cliOutputDiscoveryDeps, discoverThenRefresh, discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';

afterEach(() => {
  agentCapabilities.delete('cursor-agent');
});

describe('cursorAgentDef shape', () => {
  it('declares the expected identity and transport fields', () => {
    expect(cursorAgentDef.id).toBe('cursor-agent');
    expect(cursorAgentDef.bin).toBe('cursor-agent');
    expect(cursorAgentDef.streamFormat).toBe('json-event-stream');
    expect(cursorAgentDef.eventParser).toBe('cursor-agent');
    expect(cursorAgentDef.authProbe).toEqual({ args: ['status'], timeoutMs: 5000 });
    expect(cursorAgentDef.fallbackModels).toEqual([DEFAULT_MODEL_OPTION]);
  });
});

describe('parseCursorAgentModels', () => {
  it('returns null for empty/whitespace-only stdout', () => {
    expect(parseCursorAgentModels({ stdout: '' })).toBeNull();
    expect(parseCursorAgentModels({ stdout: '   \n  \n' })).toBeNull();
  });

  it('skips a leading "Available models" / "models" header line, case-insensitively', () => {
    const result = parseCursorAgentModels({ stdout: 'Available Models\nauto\nmodels\nsonnet-4' });
    expect(result?.map((m) => m.id)).toEqual(['default', 'auto', 'sonnet-4']);
  });

  it('skips blank lines and comment lines', () => {
    const result = parseCursorAgentModels({ stdout: '\n# a comment\nauto\n\n' });
    expect(result?.map((m) => m.id)).toEqual(['default', 'auto']);
  });

  it('parses "<id> - <label>" lines, trimming the label', () => {
    const result = parseCursorAgentModels({ stdout: 'sonnet-4 -   Sonnet 4  ' });
    expect(result).toEqual([
      { id: 'default', label: 'Default (CLI config)' },
      { id: 'sonnet-4', label: 'Sonnet 4' },
    ]);
  });

  it('uses the id as the label when no " - label" suffix is present', () => {
    const result = parseCursorAgentModels({ stdout: 'gpt-5' });
    expect(result?.find((m) => m.id === 'gpt-5')).toEqual({ id: 'gpt-5', label: 'gpt-5' });
  });

  it('de-duplicates repeated ids, keeping the first occurrence', () => {
    const result = parseCursorAgentModels({ stdout: 'auto - Auto\nauto - Auto again' });
    expect(result?.filter((m) => m.id === 'auto')).toHaveLength(1);
    expect(result?.find((m) => m.id === 'auto')?.label).toBe('Auto');
  });

  it('skips lines that do not match the id pattern at all', () => {
    const result = parseCursorAgentModels({ stdout: '!!! not-a-valid-id-start\nauto' });
    expect(result?.map((m) => m.id)).toEqual(['default', 'auto']);
  });

  it('returns null when every line is filtered out (only the synthetic default would remain)', () => {
    expect(parseCursorAgentModels({ stdout: 'models\nAvailable models' })).toBeNull();
  });
});

describe('cursorAgentDef.listModels.parse', () => {
  it('returns null when the CLI reports no models available for this account', () => {
    const result = cursorAgentDef.listModels!.parse({ stdout: 'No models available for this account.' });
    expect(result).toBeNull();
  });

  it('returns null for a no-models message shaped like an "<id> - <label>" line', () => {
    expect(cursorAgentDef.listModels.parse({ stdout: 'error - No models available for this account.' })).toBeNull();
  });

  it('returns null for blank stdout', () => {
    expect(cursorAgentDef.listModels!.parse({ stdout: '   ' })).toBeNull();
  });

  it('returns null for empty-string stdout (exercises the `stdout || \'\'` fallback)', () => {
    expect(cursorAgentDef.listModels!.parse({ stdout: '' })).toBeNull();
  });

  it('delegates to parseCursorAgentModels for real output', () => {
    const result = cursorAgentDef.listModels!.parse({ stdout: 'auto\nsonnet-4' });
    expect(result?.map((m) => m.id)).toEqual(['default', 'auto', 'sonnet-4']);
  });
});

describe('cursorAgentDef.buildArgs', () => {
  it('produces the base argv with no --trust, no --workspace, no --model', () => {
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] });
    expect(args).toEqual(['--print', '--output-format', 'stream-json', '--stream-partial-output', '--force']);
  });

  it('adds --trust only when the capability probe recorded it', () => {
    agentCapabilities.set('cursor-agent', { trust: true });
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] });
    expect(args).toContain('--trust');
  });

  it('omits --trust when the capability probe has not recorded it', () => {
    agentCapabilities.set('cursor-agent', { trust: false });
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] });
    expect(args).not.toContain('--trust');
  });

  it('omits --trust when no capability entry exists at all for this agent id', () => {
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] });
    expect(args).not.toContain('--trust');
  });

  it('omits --force entirely when permissionMode is "restricted"', () => {
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { permissionMode: 'restricted' } });
    expect(args).not.toContain('--force');
    expect(args).toEqual(['--print', '--output-format', 'stream-json', '--stream-partial-output']);
  });

  it('omits --trust in restricted mode even when the capability probe recorded it', () => {
    agentCapabilities.set('cursor-agent', { trust: true });
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { permissionMode: 'restricted' } });
    expect(args).not.toContain('--trust');
    expect(args).not.toContain('--force');
  });

  it('still emits --force (and --trust when probed) when permissionMode is explicitly "bypass"', () => {
    agentCapabilities.set('cursor-agent', { trust: true });
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { permissionMode: 'bypass' } });
    expect(args).toContain('--force');
    expect(args).toContain('--trust');
  });

  it('still adds --workspace and --model after omitting the bypass flags in restricted mode', () => {
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { permissionMode: 'restricted', model: 'gpt-5' }, runtimeContext: { cwd: '/proj' } }
    );
    expect(args).toEqual([
      '--print',
      '--output-format',
      'stream-json',
      '--stream-partial-output',
      '--workspace',
      '/proj',
      '--model',
      'gpt-5',
    ]);
  });

  it('adds --workspace <cwd> when runtimeContext.cwd is set', () => {
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { cwd: '/proj' } });
    expect(args).toContain('--workspace');
    expect(args[args.indexOf('--workspace') + 1]).toBe('/proj');
  });

  it('omits --workspace when runtimeContext.cwd is absent', () => {
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} });
    expect(args).not.toContain('--workspace');
  });

  it('adds --model <id> for a concrete model selection', () => {
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'gpt-5' } });
    expect(args).toContain('--model');
    expect(args[args.indexOf('--model') + 1]).toBe('gpt-5');
  });

  it('omits --model for the "default" sentinel', () => {
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'default' } });
    expect(args).not.toContain('--model');
  });

  it('omits --model when falsy', () => {
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: '' } });
    expect(args).not.toContain('--model');
  });

  it('builds the base argv when the second argument is omitted entirely', () => {
    expect(cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] })).toEqual(['--print', '--output-format', 'stream-json', '--stream-partial-output', '--force']);
  });

  it('adds --trust from host-scoped options.capabilities without a cached probe', () => {
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: { capabilities: { trust: true } } });
    expect(args).toEqual(['--print', '--output-format', 'stream-json', '--stream-partial-output', '--force', '--trust']);
  });

  it('lets host-scoped options.capabilities withhold --trust the cached probe recorded', () => {
    agentCapabilities.set('cursor-agent', { trust: true });
    const args = cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: { capabilities: {} } });
    expect(args).not.toContain('--trust');
  });

  it('defaults options and runtimeContext when omitted entirely', () => {
    expect(() => cursorAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] })).not.toThrow();
  });
});
describe('cursorAgentDef.discoverModels', () => {
  const listing = () => cliOutputDiscoveryDeps({ stdout: 'Available models\nauto - Auto\ngpt-5 - GPT 5\n' });

  it('reports no models while the CLI is offline, and keeps the last listing once it has one', async () => {
    const cold = await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
    expect(cold.freshness).toBe('offline-fallback');
    expect(cold.models).toEqual([]);
    const { second } = await discoverThenRefresh({ def: cursorAgentDef, deps: listing() });
    expect(second.freshness).toBe('stale');
    expect(second.models.map((model) => model.id)).toEqual(['auto', 'gpt-5']);
  });

  it('parses `cursor-agent models` output through the def\'s listing parser', async () => {
    const catalog = await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: 'Available models\ngpt-5 - GPT 5\n' }) });
    expect(catalog.freshness).toBe('fresh');
    expect(catalog.models).toEqual([expect.objectContaining({ id: 'gpt-5', label: 'GPT 5' })]);
  });

  it('treats the unauthenticated "No models available" message as no listing and falls back', async () => {
    const catalog = await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: 'No models available for this account.\n' }) });
    expect(catalog.freshness).not.toBe('fresh');
    expect(catalog.models).toEqual([]);
    const refresh = cliOutputDiscoveryDeps({ stdout: 'No models available for this account.' });
    const { second } = await discoverThenRefresh({ def: cursorAgentDef, deps: listing() }, { refresh });
    expect(second.freshness).toBe('stale');
    expect(second.models.map((model) => model.id)).toEqual(['auto', 'gpt-5']);
  });
});
