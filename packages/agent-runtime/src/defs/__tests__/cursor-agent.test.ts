import { afterEach, describe, expect, it } from 'vitest';
import { agentCapabilities } from '../../runtime-state.js';
import { cursorAgentDef } from '../cursor-agent/index.js';
import { cliOutputDiscoveryDeps, discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';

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
    expect(cursorAgentDef.fallbackModels.map((m) => m.id)).toEqual([
      'default',
      'auto',
      'sonnet-4',
      'sonnet-4-thinking',
      'gpt-5',
    ]);
  });
});

describe('Cursor listing through discoverModels', () => {
  it('falls back for empty/whitespace-only stdout', async () => {
    expect((await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: '' }) })).freshness).toBe('offline-fallback');
    expect((await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: '   \n  \n' }) })).freshness).toBe('offline-fallback');
  });

  it('skips a leading "Available models" / "models" header line, case-insensitively', async () => {
    const result = (await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: 'Available Models\nauto\nmodels\nsonnet-4' }) }));
    expect(result.models.map((m) => m.id)).toEqual(['auto', 'sonnet-4']);
  });

  it('skips blank lines and comment lines', async () => {
    const result = (await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: '\n# a comment\nauto\n\n' }) }));
    expect(result.models.map((m) => m.id)).toEqual(['auto']);
  });

  it('parses "<id> - <label>" lines, trimming the label', async () => {
    const result = (await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: 'sonnet-4 -   Sonnet 4  ' }) }));
    expect(result.models.map(({ id, label }) => ({ id, label }))).toEqual([{ id: 'sonnet-4', label: 'Sonnet 4' }]);
  });

  it('uses the id as the label when no " - label" suffix is present', async () => {
    const result = (await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: 'gpt-5' }) }));
    expect(result.models.map(({ id, label }) => ({ id, label }))).toEqual([{ id: 'gpt-5', label: 'gpt-5' }]);
  });

  it('de-duplicates repeated ids, keeping the first occurrence', async () => {
    const result = (await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: 'auto - Auto\nauto - Auto again' }) }));
    expect(result.models.filter((m) => m.id === 'auto')).toHaveLength(1);
    expect(result.models.find((m) => m.id === 'auto')?.label).toBe('Auto');
  });

  it('skips lines that do not match the id pattern at all', async () => {
    const result = (await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: '!!! not-a-valid-id-start\nauto' }) }));
    expect(result.models.map((m) => m.id)).toEqual(['auto']);
  });

  it('falls back when every line is filtered out (no native model remains)', async () => {
    expect((await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: 'models\nAvailable models' }) })).freshness).toBe('offline-fallback');
  });
});

describe('Cursor listing fallback through discoverModels', () => {
  it('falls back when the CLI reports no models available for this account', async () => {
    const result = (await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: 'No models available for this account.' }) }));
    expect(result.freshness).toBe('offline-fallback');
    expect(result.models.map(model => model.id)).toEqual(['auto', 'sonnet-4', 'sonnet-4-thinking', 'gpt-5']);
  });

  it('falls back for a no-models message shaped like an "<id> - <label>" line', async () => {
    expect((await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: 'error - No models available for this account.' }) })).freshness).toBe('offline-fallback');
  });

  it('falls back for blank stdout', async () => {
    expect((await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: '   ' }) })).freshness).toBe('offline-fallback');
  });

  it('falls back for empty-string stdout (exercises the `stdout || \'\'` fallback)', async () => {
    expect((await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: '' }) })).freshness).toBe('offline-fallback');
  });

  it('parses real output through the registered discovery path', async () => {
    const result = (await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: 'auto\nsonnet-4' }) }));
    expect(result.models.map((m) => m.id)).toEqual(['auto', 'sonnet-4']);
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
  it('falls back to the def\'s fallbackModels (minus the synthetic default) when the CLI is offline', async () => {
    const catalog = await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
    expect(catalog.freshness).toBe('offline-fallback');
    expect(catalog.models.map((model) => model.id)).toEqual(['auto', 'sonnet-4', 'sonnet-4-thinking', 'gpt-5']);
  });

  it('parses `cursor-agent models` output through the def\'s listing parser', async () => {
    const catalog = await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: 'Available models\ngpt-5 - GPT 5\n' }) });
    expect(catalog.freshness).toBe('fresh');
    expect(catalog.models).toEqual([expect.objectContaining({ id: 'gpt-5', label: 'GPT 5' })]);
  });

  it('treats the unauthenticated "No models available" message as no listing and falls back', async () => {
    const catalog = await cursorAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: 'No models available for this account.\n' }) });
    expect(catalog.freshness).not.toBe('fresh');
    expect(catalog.models.map((model) => model.id)).toEqual(['auto', 'sonnet-4', 'sonnet-4-thinking', 'gpt-5']);
  });
});
