import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAnthropicLiveModelCacheForTesting } from '../../anthropic-live-models.js';
import { agentCapabilities } from '../../runtime-state.js';
import { setClaudeCodeModelIoForTesting, type ClaudeCodeModelIo } from '../../claude-code-models.js';
import { claudeAgentDef } from '../claude/index.js';
import { sanitizeCustomModel } from '../../models.js';
import { cliOutputDiscoveryDeps, discoverThenRefresh, discoveryContext, initializeStdout, offlineDiscoveryDeps } from './discovery-fakes.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';

// These tests stub the global `fetch`, so the default pinned transport is routed back to it.
vi.mock('../../providers/connection-guard.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  pinnedFetch: ({ url, init }: { url: string; init: RequestInit }) => fetch(url, init),
}));

// Live discovery uses the real SSRF guard with an explicit, offline DNS answer.
vi.mock('node:dns', () => ({
  promises: {
    lookup: async (hostname: string) => {
      if (hostname !== 'api.anthropic.com') throw new Error(`ENOTFOUND ${hostname}`);
      return [{ address: '8.8.8.8', family: 4 }];
    },
  },
}));

afterEach(() => {
  agentCapabilities.delete('claude');
});

describe('claudeAgentDef shape', () => {
  it('declares the expected identity and transport fields', () => {
    expect(claudeAgentDef.id).toBe('claude');
    expect(claudeAgentDef.bin).toBe('claude');
    expect(claudeAgentDef.fallbackBins).toEqual(['openclaude']);
    expect(claudeAgentDef.promptViaStdin).toBe(true);
    expect(claudeAgentDef.subagentStartHook).toBe(true);
    expect(claudeAgentDef.promptInputFormat).toBe('stream-json');
    expect(claudeAgentDef.streamFormat).toBe('claude-stream-json');
    expect(claudeAgentDef.externalMcpInjection).toBe('claude-mcp-json');
    expect(claudeAgentDef.resumesSessionViaCli).toBe(true);
    expect(claudeAgentDef.authProbe).toEqual({ args: ['auth', 'status'], timeoutMs: 5000 });
    // Previous expectations for the offline list.
      // The 2026-10-07 picker refresh adds current IDs ahead of retained pinned selections.

    expect(claudeAgentDef.fallbackModels).toEqual([DEFAULT_MODEL_OPTION]);
  });

  // owner decision 2026-11-30: personal servers can be large; preserve native ToolSearch defaults.
  it('preserves native MCP tool-search defaults and background task lifetime', () => {
    expect(claudeAgentDef.env).toEqual({ CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '0' });
  });
});

describe('claudeAgentDef.buildArgs', () => {
  it('produces the base argv with no capability flags, no model, no dirs, no session', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] });
    expect(args).toEqual([
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'bypassPermissions',
    ]);
  });

  it('adds --include-partial-messages only when the capability probe recorded partialMessages', () => {
    agentCapabilities.set('claude', { partialMessages: true });
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] });
    expect(args).toContain('--include-partial-messages');
  });

  it('omits --include-partial-messages when the capability entry says false', () => {
    agentCapabilities.set('claude', { partialMessages: false });
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] });
    expect(args).not.toContain('--include-partial-messages');
  });

  it('omits --include-partial-messages when there is no capability entry at all', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] });
    expect(args).not.toContain('--include-partial-messages');
  });

  it('adds --model <id> for a concrete model selection', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'sonnet' } });
    expect(args).toContain('--model');
    expect(args[args.indexOf('--model') + 1]).toBe('sonnet');
  });

  it('omits --model for the "default" sentinel', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'default' } });
    expect(args).not.toContain('--model');
  });

  // The picker's reasoning-effort choice has to reach the CLI as real argv,
  // not merely be stored: `claude --effort <level>` is the flag, and it is
  // probe-gated on `capabilityFlags['--effort']` because an older build
  // rejects an unknown option with exit 1 rather than degrading.
  it.each([undefined, "default"])("leaves effort to the CLI without a model pick (%s)", model => {
    const options = { capabilities: { effort: true }, ...(model ? { model } : {}) };
    expect(claudeAgentDef.buildArgs({ prompt: "hi", imagePaths: [] }, { options })).not.toContain("--effort");
  });

  it('adds --effort <level> for every picker level, once the probe recorded the capability', () => {
    for (const level of ['low', 'medium', 'high', 'xhigh']) {
      agentCapabilities.set('claude', { effort: true });
      const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { reasoning: level } });
      expect(args).toContain('--effort');
      expect(args[args.indexOf('--effort') + 1]).toBe(level);
    }
  });

  it('omits --effort when the capability probe never saw the flag, so an older build is not killed by an unknown option', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { reasoning: 'high' } });
    expect(args).not.toContain('--effort');
  });

  // 'ultra' is codex's vocabulary, not Claude Code's — the CLI answers an
  // unrecognized level with a stderr warning and then runs at its default, so
  // forwarding one would look like the setting applied while doing nothing.
  // A legacy 'default' or 'max' pick, or none at all, names the level the run
  // got when the flag used to be omitted: the selected model's own default.
  it.each([
    { reasoning: 'ultra', model: undefined, expected: 'medium' },
    { reasoning: 'default', model: 'default', expected: 'medium' },
    { reasoning: 'max', model: 'claude-opus-4-7', expected: 'xhigh' },
    { reasoning: undefined, model: 'claude-sonnet-4-6', expected: 'high' },
    { reasoning: '', model: 'claude-fable-5-2', expected: 'medium' },
    { reasoning: 'max', model: 'sonnet', expected: 'medium' },
  ])('maps reasoning $reasoning on model $model to the model default --effort $expected', ({ reasoning, model, expected }) => {
    agentCapabilities.set('claude', { effort: true });
    const options = { ...(reasoning === undefined ? {} : { reasoning }), ...(model === undefined ? {} : { model }) };
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options });
    expect(args.filter((arg) => arg === '--effort')).toHaveLength(1);
    expect(args[args.indexOf('--effort') + 1]).toBe(expected);
  });

  it('declares the four picker levels and medium as the agent-wide default', () => {
    expect(claudeAgentDef.reasoningOptions?.map((r) => r.id)).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(claudeAgentDef.reasoningOptions?.map((r) => r.label)).toEqual(['Low', 'Medium', 'High', 'XHigh']);
    expect(claudeAgentDef.defaultReasoning).toBe('medium');
  });

  it('omits --model when falsy', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: '' } });
    expect(args).not.toContain('--model');
  });

  it('adds --add-dir with all non-empty string dirs when addDir capability is not explicitly false', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: ['/a', '', '/b'] });
    const idx = args.indexOf('--add-dir');
    expect(idx).toBeGreaterThan(-1);
    expect(args.slice(idx + 1, idx + 3)).toEqual(['/a', '/b']);
  });

  it('omits --add-dir entirely when the filtered dirs list is empty', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [''] });
    expect(args).not.toContain('--add-dir');
  });

  it('tolerates an explicit null extraAllowedDirs (the `|| []` fallback, distinct from the default param)', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: null as unknown as string[] });
    expect(args).not.toContain('--add-dir');
  });

  it('omits --add-dir when the capability probe explicitly recorded addDir: false, even with dirs present', () => {
    agentCapabilities.set('claude', { addDir: false });
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: ['/a'] });
    expect(args).not.toContain('--add-dir');
  });

  it('includes --add-dir when addDir capability is explicitly true', () => {
    agentCapabilities.set('claude', { addDir: true });
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: ['/a'] });
    expect(args).toContain('--add-dir');
  });

  it('uses --resume <id> when runtimeContext.resumeSessionId is a non-empty string', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { resumeSessionId: 'sess-123' } });
    expect(args).toContain('--resume');
    expect(args[args.indexOf('--resume') + 1]).toBe('sess-123');
    expect(args).not.toContain('--session-id');
  });

  it('uses --session-id <id> when resumeSessionId is absent but newSessionId is present', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { newSessionId: 'new-456' } });
    expect(args).toContain('--session-id');
    expect(args[args.indexOf('--session-id') + 1]).toBe('new-456');
    expect(args).not.toContain('--resume');
  });

  it('emits neither --resume nor --session-id when both are absent', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} });
    expect(args).not.toContain('--resume');
    expect(args).not.toContain('--session-id');
  });

  it('treats an empty-string resumeSessionId as absent and falls through to newSessionId', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { resumeSessionId: '', newSessionId: 'new-789' } });
    expect(args).not.toContain('--resume');
    expect(args).toContain('--session-id');
  });

  it('treats a null resumeSessionId as absent', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { resumeSessionId: null } });
    expect(args).not.toContain('--resume');
  });

  it('treats an empty-string newSessionId as absent (no --session-id emitted)', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { newSessionId: '' } });
    expect(args).not.toContain('--session-id');
  });

  it('always appends --permission-mode bypassPermissions as the trailing flag', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'opus' }, runtimeContext: { resumeSessionId: 'x' } });
    expect(args.slice(-2)).toEqual(['--permission-mode', 'bypassPermissions']);
  });

  it('omits --permission-mode bypassPermissions entirely when permissionMode is "restricted"', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { permissionMode: 'restricted' } });
    expect(args).not.toContain('--permission-mode');
    expect(args).not.toContain('bypassPermissions');
  });

  it('still bypasses permissions when permissionMode is left unset (backward-compatible default)', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {} });
    expect(args.slice(-2)).toEqual(['--permission-mode', 'bypassPermissions']);
  });

  it('defaults extraAllowedDirs/options/runtimeContext when omitted entirely', () => {
    expect(() => claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] })).not.toThrow();
  });

  // owner decision 2026-11-30: staged servers augment the person's own MCP.
  it('adds --mcp-config <path> without strict isolation by default', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { mcpJsonPath: '/tmp/run-abc/.mcp.json' } });
    expect(args).not.toContain('--strict-mcp-config');
    const idx = args.indexOf('--mcp-config');
    expect(idx).toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe('/tmp/run-abc/.mcp.json');
  });

  it('omits --strict-mcp-config and --mcp-config when mcpJsonPath is absent (default, unchanged behavior)', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} });
    expect(args).not.toContain('--strict-mcp-config');
    expect(args).not.toContain('--mcp-config');
  });

  it('omits --mcp-config for an empty-string mcpJsonPath', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { mcpJsonPath: '' } });
    expect(args).not.toContain('--mcp-config');
  });

  // Finding 2 (SEC-assistant-env-isolation-2026-09-07): `--allowedTools`/`--disallowedTools` were
  // never wired, which is why `BASH_PROHIBITION_BLOCK` was prompt-only. Verified against installed
  // Claude Code 2.1.263's own `-p --help`: `--disallowedTools, --disallowed-tools <tools...>` /
  // `--allowedTools, --allowed-tools <tools...>`, both "Comma or space-separated list of tool
  // names" — and confirmed live that `--disallowedTools Bash` actually refuses a Bash tool call
  // even under `--permission-mode bypassPermissions` (a prompt-only prohibition would not).
  it('omits --disallowedTools/--allowedTools entirely when neither option is set (default, unchanged behavior)', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {} });
    expect(args).not.toContain('--disallowedTools');
    expect(args).not.toContain('--allowedTools');
  });

  it('emits --disallowedTools with every name when RuntimeBuildOptions.disallowedTools is a non-empty list', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { disallowedTools: ['Bash', 'Edit', 'Write'] } });
    const idx = args.indexOf('--disallowedTools');
    expect(idx).toBeGreaterThan(-1);
    expect(args.slice(idx + 1, idx + 4)).toEqual(['Bash', 'Edit', 'Write']);
  });

  it('emits --allowedTools with every name when RuntimeBuildOptions.allowedTools is a non-empty list', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { allowedTools: ['Read', 'ToolSearch'] } });
    const idx = args.indexOf('--allowedTools');
    expect(idx).toBeGreaterThan(-1);
    expect(args.slice(idx + 1, idx + 3)).toEqual(['Read', 'ToolSearch']);
  });

  it('omits --disallowedTools for an empty array (explicit no-op, not an accidental deny-everything)', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { disallowedTools: [] } });
    expect(args).not.toContain('--disallowedTools');
  });

  it('denies the native edit/shell tools and locks MCP when nativeToolAccess is false', () => {
    expect(claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: { nativeToolAccess: false } })).toEqual([
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions',
      '--strict-mcp-config', '--disallowedTools', 'Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'BashOutput', 'KillShell',
    ]);
  });

  it('denies only the shell tools when nativeCapabilities.shell is false', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: { nativeCapabilities: { shell: false } } });
    expect(args.slice(args.indexOf('--disallowedTools'))).toEqual(['--disallowedTools', 'Bash', 'BashOutput', 'KillShell']);
  });

  it('omits --allowedTools for an empty array', () => {
    expect(claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: { allowedTools: [] } })).not.toContain('--allowedTools');
  });

  it('locks user settings with an empty --setting-sources and --disable-slash-commands, ignoring a requested list', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: { nativeCapabilities: { userSettings: false }, settingSources: ['user'], capabilities: { settingSources: true } } });
    expect(args.slice(args.indexOf('--setting-sources'))).toEqual(['--setting-sources', '', '--disable-slash-commands']);
  });

  it('honors host-scoped options.capabilities over the cached probe', () => {
    agentCapabilities.set('claude', { partialMessages: true });
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: { capabilities: { effort: true }, reasoning: 'high' } });
    expect(args).not.toContain('--include-partial-messages');
    expect(args).toContain('--effort');
  });

  it('can emit both --disallowedTools and --allowedTools in the same call', () => {
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { disallowedTools: ['Bash'], allowedTools: ['Read'] } });
    expect(args).toContain('--disallowedTools');
    expect(args).toContain('--allowedTools');
  });
});

describe('claudeAgentDef.fetchModels', () => {
  let dir: string;
  const originalHome = process.env.HOME;

  // Default: the credential-free CLI step finds nothing (no real `claude` is ever spawned, no real
  // ~/.claude.json read). Individual cases install their own fake.
  const silentIo: ClaudeCodeModelIo = { runInitialize: async () => null, readConfigFile: async () => null };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'agent-runtime-claude-fetchmodels-test-'));
    setClaudeCodeModelIoForTesting({ io: silentIo });
    resetAnthropicLiveModelCacheForTesting();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    setClaudeCodeModelIoForTesting({ io: null });
    resetAnthropicLiveModelCacheForTesting();
    vi.restoreAllMocks();
  });

  /** A fake CLI whose `initialize` answer lists `models` (the 2.1.280 shape, trimmed). */
  function cliAnswering(models: Array<{ value: string; resolvedModel?: string; displayName?: string }>): ClaudeCodeModelIo {
    const line = JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: { models } } });
    return { runInitialize: async () => `${line}\n`, readConfigFile: async () => null };
  }

  const noRoutes = () => ({ HOME: dir, MMD_MODEL_ROUTES_FILE: path.join(dir, 'no-routes.json') });

  it('returns only the CLI picker catalog with NO credential (subscription-only install)', async () => {
    setClaudeCodeModelIoForTesting({ io: cliAnswering([
      { value: 'opus[1m]', resolvedModel: 'claude-opus-5-5[1m]', displayName: 'Opus (1M context)' },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet' },
    ]) });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('no network call should have been attempted');
    });
    const result = await claudeAgentDef.fetchModels!({ resolvedBin: 'claude', env: noRoutes() });
    const ids = result!.map((m) => m.id);
    // Owner decision 2026-10-06: packaged fallback rows are offline-only and are never unioned
    // into a live answer, so a model the CLI no longer lists cannot reappear.
    expect(ids).toEqual(['opus', 'claude-opus-5-5', 'sonnet', 'claude-sonnet-5']);
    expect(ids).not.toContain('fable');
    expect(new Set(ids).size).toBe(ids.length);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falls back to ~/.claude.json\'s picker cache when the CLI probe gives nothing', async () => {
    writeFileSync(
      path.join(dir, '.claude.json'),
      JSON.stringify({ additionalModelOptionsCache: [{ value: 'claude-fable-6[1m]', label: 'Fable 6' }] }),
      'utf8',
    );
    // Real file read against the temp HOME; only the CLI spawn is faked.
    setClaudeCodeModelIoForTesting({ io: {
      runInitialize: async () => null,
      readConfigFile: async (p) => (await import('node:fs/promises')).readFile(p, 'utf8').catch(() => null),
    } });
    const result = await claudeAgentDef.fetchModels!({ resolvedBin: 'claude', env: noRoutes() });
    expect(result!.map((m) => m.id)).toEqual(['claude-fable-6']);
  });

  it('returns null (static list renders) when the CLI and a malformed ~/.claude.json both give nothing', async () => {
    writeFileSync(path.join(dir, '.claude.json'), '{not json', 'utf8');
    setClaudeCodeModelIoForTesting({ io: {
      runInitialize: async () => 'error: unknown option\n',
      readConfigFile: async (p) => (await import('node:fs/promises')).readFile(p, 'utf8').catch(() => null),
    } });
    await expect(claudeAgentDef.fetchModels!({ resolvedBin: 'claude', env: noRoutes() })).resolves.toBeNull();
  });

  it('keeps the BYOK path when the CLI step finds nothing, and unions both live sources when both answer', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(
      JSON.stringify({ data: [{ id: 'claude-api-only-1', display_name: 'API only', type: 'model' }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ) as unknown as Response);
    const byokOnly = await claudeAgentDef.fetchModels!({ resolvedBin: 'claude', env: { ...noRoutes(), ANTHROPIC_API_KEY: 'sk-a' } });
    expect(byokOnly!.map((m) => m.id)).toEqual(['claude-api-only-1']);

    resetAnthropicLiveModelCacheForTesting();
    setClaudeCodeModelIoForTesting({ io: cliAnswering([{ value: 'claude-opus-5-5' }]) });
    const both = await claudeAgentDef.fetchModels!({ resolvedBin: 'claude', env: { ...noRoutes(), ANTHROPIC_API_KEY: 'sk-a' } });
    expect(both!.map((m) => m.id)).toEqual(['claude-opus-5-5', 'claude-api-only-1']);
  });

  it('falls back to null when no mmd routes file is resolvable (no HOME, no override)', async () => {
    const result = await claudeAgentDef.fetchModels!({ resolvedBin: 'claude', env: {} });
    // With an empty env (no HOME, no MMD_MODEL_ROUTES_FILE), resolveMmdRoutesFile
    // falls back to the real OS homedir(), which normally exists on this dev
    // machine and won't have a mms/model-routes.json file, so this resolves to
    // null (file not found) rather than throwing.
    expect(result).toBeNull();
  });

  it('returns the mmd route ids without the static fallback models when a valid routes file exists', async () => {
    const routesFile = path.join(dir, 'model-routes.json');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      routesFile,
      JSON.stringify({
        routes: {
          'my-routed-model': { primary: { anthropic_base_url: 'https://example.com', api_key: 'k' } },
        },
      }),
      'utf8',
    );
    const result = await claudeAgentDef.fetchModels!({ resolvedBin: 'claude', env: { MMD_MODEL_ROUTES_FILE: routesFile } });
    expect(result).not.toBeNull();
    expect(result!.some((m) => m.id === 'my-routed-model')).toBe(true);
    // Packaged fallback rows are offline-only; only the default sentinel accompanies the routes.
    expect(result!.map((m) => m.id)).toEqual(['default', 'my-routed-model']);
  });

  it('returns null when the configured routes file does not exist', async () => {
    const result = await claudeAgentDef.fetchModels!({ resolvedBin: 'claude', env: {
      MMD_MODEL_ROUTES_FILE: path.join(dir, 'does-not-exist.json'),
    } });
    expect(result).toBeNull();
  });
});


/** What the Local-CLI picker offers: the rows of the CLI's own `initialize` answer. */
describe('claudeAgentDef.discoverModels', () => {
  const discover = (models: unknown[]) => claudeAgentDef.discoverModels(
    { context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: initializeStdout({ models }) }) });

  // These cases previously exercised the packaged picker rows.
/**
 * The reported symptom, pinned. The Local-CLI picker renders `fallbackModels` verbatim whenever no
 * live source answers, which is the ordinary case for a subscription-authenticated `claude` with no
 * mmd routes file and no API key — so an id absent from this list is an id the operator cannot pick.
 */

    // `~/.claude.json`'s server-fetched cache spells Fable `claude-fable-5-1[1m]`. Copying that
    // verbatim would put an id in the picker that the chat path then refuses.

  it('lists an alias beside the concrete model it resolves to', async () => {
    const catalog = await discover([
      { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable' },
      { value: 'claude-fable-5-1' },
    ]);
    expect(catalog.freshness).toBe('fresh');
    expect(catalog.models.map((model) => model.id)).toEqual(['fable', 'claude-fable-5-2', 'claude-fable-5-1']);
  });

  it('lists the default row as the model it resolves to and preselects it', async () => {
    const catalog = await discover([{ value: 'default', resolvedModel: 'claude-opus-5-6' }, { value: 'sonnet' }]);
    expect(catalog.models.map((model) => model.id)).toEqual(['claude-opus-5-6', 'sonnet']);
    expect(catalog.defaultSelectionId).toBe('claude-opus-5-6');
  });

  it('keeps a bracketed long-context id, which `sanitizeCustomModel` accepts', async () => {
    const catalog = await discover([{ value: 'claude-fable-5-1[1m]' }]);
    expect(catalog.models.map((model) => model.id)).toEqual(['claude-fable-5-1[1m]']);
    expect(sanitizeCustomModel({ id: 'claude-fable-5-1[1m]' })).toBe('claude-fable-5-1[1m]');
  });

  it('reports no models while every probe is offline, and keeps the last listing once it has one', async () => {
    const cold = await claudeAgentDef.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
    expect(cold.freshness).toBe('offline-fallback');
    expect(cold.models).toEqual([]);
    const stdout = initializeStdout({ models: [{ value: 'claude-opus-5-5' }] });
    const { second } = await discoverThenRefresh({ def: claudeAgentDef, deps: cliOutputDiscoveryDeps({ stdout }) });
    expect(second.freshness).toBe('stale');
    expect(second.models.map((model) => model.id)).toEqual(['claude-opus-5-5']);
  });
});
