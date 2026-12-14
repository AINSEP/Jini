import { afterEach, describe, expect, it } from 'vitest';
import { agentCapabilities } from '../../runtime-state.js';
import { codebuddyAgentDef } from '../codebuddy/index.js';
import { discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';

afterEach(() => {
  agentCapabilities.delete('codebuddy');
});

describe('codebuddyAgentDef shape', () => {
  it('declares the expected identity and transport fields', () => {
    expect(codebuddyAgentDef.id).toBe('codebuddy');
    expect(codebuddyAgentDef.bin).toBe('codebuddy');
    expect(codebuddyAgentDef.fallbackBins).toEqual(['cbc']);
    expect(codebuddyAgentDef.promptViaStdin).toBe(true);
    expect(codebuddyAgentDef.promptInputFormat).toBe('stream-json');
    expect(codebuddyAgentDef.streamFormat).toBe('claude-stream-json');
    expect(codebuddyAgentDef.externalMcpInjection).toBe('claude-mcp-json');
    expect(codebuddyAgentDef.resumesSessionViaCli).toBe(true);
    expect(codebuddyAgentDef.reasoningOptions?.map((r) => r.id)).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(codebuddyAgentDef.reasoningOptions?.map((r) => r.label)).toEqual(['Low', 'Medium', 'High', 'XHigh']);
    expect(codebuddyAgentDef.defaultReasoning).toBe('medium');
    expect(codebuddyAgentDef.fallbackModels[0]?.id).toBe('default');
  });
});

describe('codebuddyAgentDef.buildArgs', () => {
  it('produces the base argv with no capability flags, no model, no dirs, no session, and the default --effort medium', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] });
    expect(args).toEqual([
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--effort',
      'medium',
      '--permission-mode',
      'bypassPermissions',
    ]);
  });

  it('adds --include-partial-messages only when the capability probe recorded partialMessages', () => {
    agentCapabilities.set('codebuddy', { partialMessages: true });
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] });
    expect(args).toContain('--include-partial-messages');
  });

  it('omits --include-partial-messages when there is no capability entry at all', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] });
    expect(args).not.toContain('--include-partial-messages');
  });

  it('adds --model <id> for a concrete model selection', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'glm-5.1-ioa' } });
    expect(args).toContain('--model');
    expect(args[args.indexOf('--model') + 1]).toBe('glm-5.1-ioa');
  });

  it('omits --model for the "default" sentinel and when falsy', () => {
    expect(codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'default' } })).not.toContain('--model');
    expect(codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: '' } })).not.toContain('--model');
  });

  it('adds --effort <level> for a concrete reasoning selection', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { reasoning: 'high' } });
    expect(args).toContain('--effort');
    expect(args[args.indexOf('--effort') + 1]).toBe('high');
  });

  // A legacy, unknown or missing level names the default the picker preselects, so the CLI's own
  // config cannot run a level the picker never showed.
  it.each([{ reasoning: 'default' }, { reasoning: '' }, { reasoning: 'max' }, { reasoning: 'minimal' }, { reasoning: 'nonsense' }, {}])('passes the default --effort medium for %j', (options) => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options });
    expect(args.filter((arg) => arg === '--effort')).toHaveLength(1);
    expect(args[args.indexOf('--effort') + 1]).toBe('medium');
  });

  it.each(['low', 'medium', 'high', 'xhigh'])('passes the picker level %s through to --effort unchanged', (reasoning) => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { reasoning } });
    expect(args[args.indexOf('--effort') + 1]).toBe(reasoning);
  });

  it('adds --add-dir with all non-empty string dirs by default', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: ['/a', '', '/b'] });
    const idx = args.indexOf('--add-dir');
    expect(idx).toBeGreaterThan(-1);
    expect(args.slice(idx + 1, idx + 3)).toEqual(['/a', '/b']);
  });

  it('omits --add-dir entirely when the filtered dirs list is empty', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [''] });
    expect(args).not.toContain('--add-dir');
  });

  it('tolerates an explicit null extraAllowedDirs (the `|| []` fallback, distinct from the default param)', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: null as unknown as string[] });
    expect(args).not.toContain('--add-dir');
  });

  it('omits --add-dir when the capability probe explicitly recorded addDir: false, even with dirs present', () => {
    agentCapabilities.set('codebuddy', { addDir: false });
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: ['/a'] });
    expect(args).not.toContain('--add-dir');
  });

  it('uses --resume <id> when runtimeContext.resumeSessionId is a non-empty string', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { resumeSessionId: 'sess-123' } });
    expect(args).toContain('--resume');
    expect(args[args.indexOf('--resume') + 1]).toBe('sess-123');
    expect(args).not.toContain('--session-id');
  });

  it('uses --session-id <id> when resumeSessionId is absent but newSessionId is present', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { newSessionId: 'new-456' } });
    expect(args).toContain('--session-id');
    expect(args[args.indexOf('--session-id') + 1]).toBe('new-456');
  });

  it('emits neither --resume nor --session-id when both are absent', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} });
    expect(args).not.toContain('--resume');
    expect(args).not.toContain('--session-id');
  });

  it('treats an empty-string resumeSessionId as absent', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { resumeSessionId: '' } });
    expect(args).not.toContain('--resume');
  });

  it('treats an empty-string newSessionId as absent', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { newSessionId: '' } });
    expect(args).not.toContain('--session-id');
  });

  it('always appends --permission-mode bypassPermissions as the trailing flag', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'gpt-5.5' }, runtimeContext: { resumeSessionId: 'x' } });
    expect(args.slice(-2)).toEqual(['--permission-mode', 'bypassPermissions']);
  });

  it('omits --permission-mode bypassPermissions entirely when permissionMode is "restricted"', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { permissionMode: 'restricted' } });
    expect(args).not.toContain('--permission-mode');
    expect(args).not.toContain('bypassPermissions');
  });

  it('prefers --resume over --session-id when both ids are present', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { runtimeContext: { resumeSessionId: 'old', newSessionId: 'new' } });
    expect(args).toContain('--resume');
    expect(args).not.toContain('--session-id');
  });

  it('honors host-scoped options.capabilities over the cached probe', () => {
    agentCapabilities.set('codebuddy', { partialMessages: true });
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: ['/d'], options: { capabilities: { addDir: false } } });
    expect(args).not.toContain('--include-partial-messages');
    expect(args).not.toContain('--add-dir');
  });

  it('defaults extraAllowedDirs/options/runtimeContext when omitted entirely', () => {
    expect(() => codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] })).not.toThrow();
  });
});

// Codebuddy declares the same `externalMcpInjection: 'claude-mcp-json'` strategy as the claude def,
// and the executor already staged the same `.mcp.json` for it — but buildArgs never consumed the
// path, so Codebuddy was left relying on headless auto-discovery, the exact trust-prompt hang the
// claude fix exists to avoid. These mirror claude.test.ts's equivalent block.
describe('codebuddyAgentDef.buildArgs — staged .mcp.json delivery', () => {
  // owner decision 2026-11-30: staged servers augment the person's own MCP.
  it('adds --mcp-config <path> without strict isolation by default', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { mcpJsonPath: '/tmp/run-abc/.mcp.json' } });
    expect(args).not.toContain('--strict-mcp-config');
    const idx = args.indexOf('--mcp-config');
    expect(idx).toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe('/tmp/run-abc/.mcp.json');
  });

  it('omits --strict-mcp-config and --mcp-config when mcpJsonPath is absent (default, unchanged behavior)', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} });
    expect(args).not.toContain('--strict-mcp-config');
    expect(args).not.toContain('--mcp-config');
  });

  it('omits --mcp-config for an empty-string mcpJsonPath', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { mcpJsonPath: '' } });
    expect(args).not.toContain('--mcp-config');
  });

  // owner decision 2026-11-30: explicit MCP OFF still isolates; default ON augments.
  // `--strict-mcp-config` is what stops the spawned CLI from also loading the interactive
  // developer's own global/project MCP servers. Both flags are documented on Codebuddy's own CLI
  // reference, so the isolation guarantee is not quietly weaker here than it is for claude.
  it('keeps strict isolation when personal MCP is explicitly off', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { nativeCapabilities: { userMcp: false } }, runtimeContext: { mcpJsonPath: '/x/.mcp.json' } });
    expect(args).toContain('--strict-mcp-config');
    expect(args.indexOf('--strict-mcp-config')).toBeLessThan(args.indexOf('--mcp-config'));
  });

  it('composes with the other flags rather than replacing them', () => {
    const args = codebuddyAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: ['/a'], options: { model: 'gpt-5.5', reasoning: 'high' }, runtimeContext: { resumeSessionId: 'sess-1', mcpJsonPath: '/x/.mcp.json' } }
    );
    expect(args).toEqual(expect.arrayContaining(['--model', 'gpt-5.5', '--effort', 'high', '--add-dir', '--resume']));
    // owner decision 2026-11-30: the explicit bridge is additive by default.
    expect(args.slice(-2)).toEqual(['--mcp-config', '/x/.mcp.json']);
    expect(args).not.toContain('--strict-mcp-config');
  });
});

describe('codebuddyAgentDef.discoverModels', () => {
  it('falls back to the def\'s fallbackModels (minus the synthetic default) when every probe is offline', async () => {
    const catalog = await codebuddyAgentDef.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
    expect(catalog.freshness).toBe('offline-fallback');
    expect(catalog.models.map((model) => model.id)).toEqual(codebuddyAgentDef.fallbackModels.slice(1).map((model) => model.id));
  });
});
