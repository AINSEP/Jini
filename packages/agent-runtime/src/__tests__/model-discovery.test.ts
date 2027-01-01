import { describe, expect, it, vi } from 'vitest';
import { AGENT_DEFS } from '../registry.js';
import { createAgentModelDiscovery, MODEL_CATALOG_TTL_MS, MODEL_NEGATIVE_TTL_MS, modelDiscoveryForDef, offlineSnapshot, resolveModelForLaunch, withModelProbeTimeout } from '../model-discovery-native.js';
import { inAgentScope } from '../agent-turns.js';
import { createProbeScheduler } from '../probe-scheduler.js';
import { parseClaudeInitializeMetadata, parsePiRpcMetadata } from '../model-discovery-adapters.js';
import { parseCodexDebugModels } from '../defs/codex/index.js';
import { antigravityAgentDef, parseAgyModels } from '../defs/antigravity/index.js';
import { parseGrokBuildModels } from '../defs/grok-build/index.js';
import { parseLineSeparatedModels } from '../defs/shared.js';
import type {
  ModelDiscoveryContext,
  ModelDiscoveryDeps,
  ModelProbeResult,
} from '@jini-ai/core/contracts/agents';

const context: ModelDiscoveryContext = { executable: '/cli', version: '1', cwd: '/workspace', env: { HOME: '/home/fake' } };
function fakeDeps() {
  let time = 0; let calls = 0;
  let output = 'provider/model-new\n'; let failure: Error | null = null;
  const files = new Map<string, string>();
  const metadata: ModelProbeResult = { models: [{ id: 'model-new', label: 'Model New' }], defaultSelectionId: 'model-new', source: 'rpc', coverage: 'account' };
  const deps: ModelDiscoveryDeps = {
    process: { async run() { calls++; if (failure) throw failure; return { stdout: output, stderr: '' }; } },
    fs: { async read(path) { return files.get(path) ?? null; } },
    http: { async list() { return { ok: true, kind: 'success', latencyMs: 1, models: [{ id: 'model-new', label: 'Model New' }] }; } },
    credential: { async connection() { return { protocol: 'openai', apiKey: 'secret-test-key', baseUrl: 'https://provider.example/v1' }; } },
    acp: { async probe() { calls++; return metadata; } }, rpc: { async probe() { calls++; return metadata; } },
    clock: { now: () => time }, cache: new Map(),
  };
  return { deps, files, metadata, get calls() { return calls; }, advance(ms: number) { time += ms; }, setOutput(value: string) { output = value; }, fail(value: Error | null) { failure = value; } };
}
function cliPort() {
  return createAgentModelDiscovery('test-cli', { args: ['models'], parse: parseLineSeparatedModels, fallbackModels: () => [{ id: 'retired-model', label: 'Retired Model' }] });
}

describe('every registered definition has discovery and default-resolution capabilities', () => {
  for (const def of AGENT_DEFS) {
    it(`${def.id} declares both ports and can consume dynamic metadata`, async () => {
      expect(typeof def.discoverModels).toBe('function');
      expect(typeof def.resolveDefaultModel).toBe('function');
      const fake = fakeDeps();
      fake.files.set('/home/fake/.codebuddy/settings.json', JSON.stringify({ additionalModelOptionsCache: [{ value: 'model-new' }] }));
      if (def.id === 'codex') fake.setOutput(JSON.stringify({ models: [{ slug: 'model-new', display_name: 'Model New' }] }));
      else if (def.id === 'antigravity') fake.setOutput('Fetching available models...\nmodel-new\tModel New\n');
      else if (def.id === 'claude' || def.id === 'codebuddy') fake.setOutput(JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: { models: [{ value: 'default', resolvedModel: 'model-new', displayName: 'Model New' }] } } }));
      else if (def.id === 'amr') fake.setOutput(JSON.stringify({ source: 'remote', data: [{ id: 'claude-model-new' }] }));
      else if (def.id === 'grok-build') fake.setOutput('Default model: model-new\n- model-new\n');
      const catalog = await def.discoverModels!({ context }, { deps: fake.deps });
      expect(catalog.source).not.toBe('offline-fallback');
      expect(catalog.freshness).toBe('fresh');
      expect(catalog.models.some((row) => row.id.includes('model-new'))).toBe(true);
      const resolution = await def.resolveDefaultModel!({ context, catalog }, { deps: fake.deps });
      const selected = catalog.models.find((row) => row.id === catalog.defaultSelectionId);
      if (selected?.identityKind === 'concrete') {
        expect(resolution.status).toBe('resolved');
        expect(resolution.status === 'resolved' && resolution.id).toBe(selected.id);
      } else {
        expect(resolution.status).toBe('unresolved');
        expect(resolution.status === 'unresolved' && resolution.reason.length > 0).toBe(true);
      }
    });
  }
});

describe('OpenCode discovery provenance', () => {
  it('reports the effective settings default separately from raw settings and history', async () => {
    const fake = fakeDeps();
    fake.files.set('/workspace/opencode.json', '{"model":"raw/default"}');
    fake.files.set('/home/fake/.local/state/opencode/model.json', '{"recent":[{"providerID":"previous","modelID":"used"}]}');
    fake.deps.process.run = async ({ args }) => ({
      stdout: args[0] === 'models' ? 'effective/selected\nprevious/used\n'
        : '{"model":"effective/selected","provider":{"effective":{}}}',
      stderr: '',
    });
    const def = AGENT_DEFS.find(row => row.id === 'opencode')!;
    const catalog = await def.discoverModels!({ context }, { deps: fake.deps });
    expect(catalog.configuredDefaultModel).toEqual({ id: 'effective/selected', source: 'config-file' });
    // `previous` is not declared in settings, but the CLI lists a model from it.
    expect(catalog.configuredProviders).toEqual([{ id: 'effective', source: 'config-file' }, { id: 'previous', source: 'cli' }]);
    expect(catalog.recentModel).toEqual({ id: 'previous/used', source: 'history' });
  });

  it('adds a provider only the model list knows, and drops it when the listing fails', async () => {
    const fake = fakeDeps();
    let broken = false;
    fake.deps.process.run = async ({ args }) => {
      if (args[0] === 'models' && broken) throw new Error('listing failed');
      return { stdout: args[0] === 'models' ? 'from-env/model\n' : '{}', stderr: '' };
    };
    const def = AGENT_DEFS.find(row => row.id === 'opencode')!;
    const listed = await def.discoverModels!({ context }, { deps: fake.deps });
    expect(listed.configuredProviders).toEqual([{ id: 'from-env', source: 'cli' }]);
    broken = true;
    const failed = await def.discoverModels!({ context }, { deps: fake.deps, force: true });
    expect(failed.configuredProviders).toEqual([]);
  });

  it('reports merged provider IDs independently of recent model history', async () => {
    const fake = fakeDeps();
    const scope = { ...context, env: { ...context.env, OPENCODE_CONFIG_CONTENT: '{"provider":{"inline":{}}}' } };
    fake.files.set('/workspace/opencode.json', '{"provider":{"raw-only":{}}}');
    fake.files.set('/home/fake/.local/state/opencode/model.json', '{"recent":[{"providerID":"previous","modelID":"used"}]}');
    const commands: string[][] = [];
    fake.deps.process.run = async ({ args, context: actual }) => {
      expect(actual).toEqual(scope);
      commands.push([...args]);
      return { stdout: args[0] === 'models' ? 'merged/current\nprevious/used\n'
        : '{"provider":{"merged":{"options":{"apiKey":"secret"}},"inline":{}}}', stderr: '' };
    };
    const def = AGENT_DEFS.find(row => row.id === 'opencode')!;
    const catalog = await def.discoverModels!({ context: scope }, { deps: fake.deps });
    expect(commands).toEqual([['debug', 'config'], ['models', '--verbose']]);
    expect(catalog.configuredProviders).toEqual([
      { id: 'inline', source: 'config-file' }, { id: 'merged', source: 'config-file' }, { id: 'previous', source: 'cli' },
    ]);
    expect(catalog.recentModel).toEqual({ id: 'previous/used', source: 'history' });
    expect(catalog.configuredDefaultModel).toBeUndefined();
    expect(catalog.models.map(({ id }) => id)).toEqual(['merged/current', 'previous/used']);
    expect(await def.resolveDefaultModel!({ context: scope, catalog }, { deps: fake.deps }))
      .toMatchObject({ status: 'unresolved', reason: expect.stringContaining('No free OpenCode model') });
    expect(await def.discoverModels!({ context: scope }, { deps: fake.deps })).toEqual(catalog);
    expect(commands).toHaveLength(2);

    fake.files.set('/workspace/opencode.json', '{"model":"merged/current","provider":{"raw-only":{}}}');
    const configured = await def.discoverModels!({ context: scope }, { deps: fake.deps });
    expect(configured.configuredProviders).toEqual(catalog.configuredProviders);
    expect(configured.recentModel).toEqual(catalog.recentModel);
    expect(await def.resolveDefaultModel!({ context: scope, catalog: configured }, { deps: fake.deps }))
      .toMatchObject({ status: 'unresolved', reason: expect.stringContaining('No free OpenCode model') });
  });
});

describe('shared adapter conformance', () => {
  it('includes Gemini 4 Argon variants in the offline Antigravity catalog', async () => {
    const fake = fakeDeps();
    fake.fail(new Error('offline'));
    const cold = await antigravityAgentDef.discoverModels({ context }, { deps: fake.deps });
    expect(cold.freshness).toBe('offline-fallback');
    expect(cold.models).toEqual([]);
    const offline = fake.deps.process.run;
    fake.deps.process.run = async () => ({
      stdout: ['High', 'Medium', 'Low'].map(level => `gemini-4-argon-${level.toLowerCase()}\tGemini 4 Argon ${level}`).join('\n'),
      stderr: '',
    });
    const fresh = await antigravityAgentDef.discoverModels({ context }, { deps: fake.deps, force: true });
    expect(fresh.freshness).toBe('fresh');
    fake.deps.process.run = offline;
    const catalog = await antigravityAgentDef.discoverModels({ context }, { deps: fake.deps, force: true });
    expect(catalog.freshness).toBe('stale');
    expect(catalog.models.map(model => model.id)).toContain('gemini-4-argon-high');
    expect(catalog.models).toEqual(expect.arrayContaining([
      { id: 'gemini-4-argon-high', label: 'Gemini 4 Argon High', identityKind: 'concrete' },
      { id: 'gemini-4-argon-medium', label: 'Gemini 4 Argon Medium', identityKind: 'concrete' },
      { id: 'gemini-4-argon-low', label: 'Gemini 4 Argon Low', identityKind: 'concrete' },
    ]));
  });
  it('lets Antigravity finish after eight seconds within its declared listing budget', async () => {
    vi.useFakeTimers();
    const fake = fakeDeps();
    fake.deps.process.run = () => new Promise(resolve => {
      setTimeout(() => resolve({ stdout: 'gemini-4-argon-high\tGemini 4 Argon High\n', stderr: '' }), 9_000);
    });
    try {
      const result = antigravityAgentDef.discoverModels({ context }, { deps: fake.deps });
      await vi.advanceTimersByTimeAsync(9_000);
      expect((await result).freshness).toBe('fresh');
      expect((await result).models.map(model => model.id)).toEqual(['gemini-4-argon-high']);
    } finally { await vi.runAllTimersAsync(); vi.useRealTimers(); }
  });
  it('does not start an already cancelled effect', async () => {
    const controller = new AbortController(); controller.abort(); let calls = 0;
    await expect(withModelProbeTimeout({ work: async () => { calls++; }, timeoutMs: 1000 }, { parent: controller.signal })).rejects.toThrow('Probe cancelled');
    expect(calls).toBe(0);
  });
  it('aborts the effect port on timeout without retaining its error text', async () => {
    let stopped = false;
    await expect(withModelProbeTimeout({ work: (signal) => new Promise<never>(() => {
      signal.addEventListener('abort', () => { stopped = true; });
    }), timeoutMs: 1 })).rejects.toThrow('Probe timed out');
    expect(stopped).toBe(true);
  });
  it('discovers additions and removals without editing a def or merging static hints', async () => {
    const fake = fakeDeps(); const port = cliPort();
    const first = await port.discoverModels({ context }, { deps: fake.deps });
    expect(first.models.map((row) => row.id)).toEqual(['provider/model-new']);
    fake.setOutput('provider/model-next\n');
    const next = await port.discoverModels({ context }, { deps: fake.deps, force: true });
    expect(next.models.map((row) => row.id)).toEqual(['provider/model-next']);
    expect(next.freshness).toBe('fresh');
  });
  it('coalesces probes, expires at 15 minutes, and bypasses TTL on explicit refresh', async () => {
    const fake = fakeDeps(); const port = cliPort();
    const [a, b] = await Promise.all([port.discoverModels({ context }, { deps: fake.deps }), port.discoverModels({ context }, { deps: fake.deps })]);
    expect(a).toEqual(b); expect(fake.calls).toBe(1);
    await port.discoverModels({ context }, { deps: fake.deps }); expect(fake.calls).toBe(1);
    fake.advance(MODEL_CATALOG_TTL_MS);
    await port.discoverModels({ context }, { deps: fake.deps }); expect(fake.calls).toBe(2);
    await port.discoverModels({ context }, { deps: fake.deps, force: true }); expect(fake.calls).toBe(3);
  });
  it('isolates executable/version, cwd, profile, config and account scopes', async () => {
    const fake = fakeDeps(); const port = cliPort();
    const scopes = [context, { ...context, executable: '/other' }, { ...context, version: '2' }, { ...context, cwd: '/other' }, { ...context, profile: 'work' }, { ...context, configFingerprint: 'new' }, { ...context, accountScope: 'other' }, { ...context, env: { ...context.env, API_KEY: 'different-secret' } }];
    const catalogs = await Promise.all(scopes.map((scope) => port.discoverModels({ context: scope }, { deps: fake.deps })));
    expect(new Set(catalogs.map((row) => row.launchFingerprint)).size).toBe(scopes.length);
    expect(fake.calls).toBe(scopes.length);
  });
  it('negative-caches failure for 30 seconds and labels last good results as stale', async () => {
    const fake = fakeDeps(); const port = cliPort();
    const good = await port.discoverModels({ context }, { deps: fake.deps });
    fake.fail(new Error('offline secret-test-key'));
    const stale = await port.discoverModels({ context }, { deps: fake.deps, force: true });
    expect(stale.freshness).toBe('stale'); expect(stale.fetchedAt).toBe(good.fetchedAt);
    expect(Date.parse(stale.expiresAt)).toBe(MODEL_NEGATIVE_TTL_MS);
    expect(JSON.stringify(stale.diagnostics)).not.toContain('secret-test-key');
    await port.discoverModels({ context }, { deps: fake.deps }); expect(fake.calls).toBe(2);
    fake.advance(MODEL_NEGATIVE_TTL_MS);
    await port.discoverModels({ context }, { deps: fake.deps }); expect(fake.calls).toBe(3);
  });
  it.each([
    ['codex', '/home/fake/.codex/models_cache.json', { models: [{ slug: 'cached-model' }] }, '{"models":[{"slug":"recovered-model"}]}'],
    ['opencode', '/home/fake/.cache/opencode/models.json', { provider: { models: { 'cached-model': {} } } }, 'provider/recovered-model\n'],
    ['claude', '/home/fake/.claude.json', { additionalModelOptionsCache: [{ value: 'cached-model' }] }, '{"type":"control_response","response":{"subtype":"success","response":{"models":[{"value":"recovered-model"}]}}}'],
    ['codebuddy', '/home/fake/.codebuddy/settings.json', { additionalModelOptionsCache: [{ value: 'cached-model' }] }, '{"type":"control_response","response":{"subtype":"success","response":{"models":[{"value":"recovered-model"}]}}}'],
  ] as const)('reuses %s disk fallback through 29,999 ms and shares live recovery at 30,000 ms', async (agentId, cachePath, disk, liveOutput) => {
    const fake = fakeDeps();
    const def = AGENT_DEFS.find(row => row.id === agentId)!;
    fake.files.set(cachePath, JSON.stringify(disk));
    fake.fail(new Error('Live discovery offline'));
    fake.deps.http.list = async () => { throw new Error('Provider offline'); };
    const first = await def.discoverModels!({ context }, { deps: fake.deps });
    expect(first.source).toBe('cli-cache');
    expect(first.freshness).toBe('stale');
    expect(Date.parse(first.expiresAt)).toBe(MODEL_NEGATIVE_TTL_MS);
    const initialCalls = fake.calls;
    // OpenCode refreshes the effective configuration alongside its model listing.
    const refreshCalls = agentId === 'opencode' ? 2 : 1;
    fake.advance(MODEL_NEGATIVE_TTL_MS - 1);
    fake.fail(null); fake.setOutput(liveOutput);
    expect(await def.discoverModels!({ context }, { deps: fake.deps })).toEqual(first);
    expect(fake.calls).toBe(initialCalls);
    fake.advance(1);
    const [next, concurrent] = await Promise.all([def.discoverModels!({ context }, { deps: fake.deps }), def.discoverModels!({ context }, { deps: fake.deps })]);
    expect(next.models.map(row => row.id)).toEqual([agentId === 'opencode' ? 'provider/recovered-model' : 'recovered-model']);
    expect(next.freshness).toBe('fresh');
    expect(Date.parse(next.expiresAt)).toBe(MODEL_NEGATIVE_TTL_MS + MODEL_CATALOG_TTL_MS);
    expect(concurrent).toEqual(next);
    expect(fake.calls).toBe(initialCalls + refreshCalls);
    fake.advance(MODEL_CATALOG_TTL_MS - 1);
    expect(await def.discoverModels!({ context }, { deps: fake.deps })).toEqual(next);
    expect(fake.calls).toBe(initialCalls + refreshCalls);
  });
  it('labels packaged rows as offline fallback and never resolves a routing mode', async () => {
    const fake = fakeDeps(); fake.fail(new Error('secret-test-key'));
    const catalog = await cliPort().discoverModels({ context }, { deps: fake.deps });
    expect(catalog.source).toBe('offline-fallback'); expect(catalog.freshness).toBe('offline-fallback');
    expect(catalog.models.map((row) => row.id)).toEqual(['retired-model']);
    for (const id of ['auto', 'adaptive', 'smart', 'vercel-ai-gateway', 'provider/auto']) {
      const routing = { ...context, model: id };
      const port = cliPort(); fake.fail(null); fake.setOutput(`${id}\n`);
      const live = await port.discoverModels({ context: routing }, { deps: fake.deps });
      const resolution = await port.resolveDefaultModel({ context: routing, catalog: live }, { deps: fake.deps });
      expect(resolution).toEqual({ status: 'unresolved', selectionId: id, reason: 'The configured selection has no concrete model evidence.' });
    }
  });
  it('preserves ACP native current selection and resolves only a concrete row', async () => {
    const def = AGENT_DEFS.find((row) => row.id === 'goose')!;
    const fake = fakeDeps();
    const catalog = await def.discoverModels!({ context }, { deps: fake.deps });
    expect(catalog.defaultSelectionId).toBe('model-new');
    const resolution = await def.resolveDefaultModel!({ context, catalog }, { deps: fake.deps });
    expect(resolution.status === 'resolved' && resolution.id).toBe('model-new');
  });
  it('pins the configured Codex model to the native launch flag', async () => {
    const def = AGENT_DEFS.find((row) => row.id === 'codex')!; const fake = fakeDeps();
    fake.files.set('/home/fake/.codex/config.toml', 'model = "gpt-new"\n');
    fake.setOutput('{"models":[{"slug":"gpt-new","display_name":"GPT New"}]}');
    const pinned = await resolveModelForLaunch({ def, context }, { deps: fake.deps });
    expect(pinned.model).toBe('gpt-new');
    const args = def.buildArgs({ prompt: 'test', imagePaths: [] }, { options: { model: pinned.model } });
    expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2)).toEqual(['--model', 'gpt-new']);
  });
  it('maps Antigravity display-name settings to the live slug', async () => {
    const def = AGENT_DEFS.find((row) => row.id === 'antigravity')!; const fake = fakeDeps();
    fake.files.set('/home/fake/.gemini/antigravity-cli/settings.json', '{"model":"Gemini Flash High"}');
    fake.setOutput('gemini-flash-high\tGemini Flash High\n');
    const pinned = await resolveModelForLaunch({ def, context }, { deps: fake.deps });
    expect(pinned.model).toBe('gemini-flash-high');
    const args = def.buildArgs({ prompt: 'test', imagePaths: [] }, { options: { model: pinned.model } });
    expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2)).toEqual(['--model', 'gemini-flash-high']);
  });
  it('refuses an old default snapshot after the config changes, including resumed sessions', async () => {
    const def = AGENT_DEFS.find((row) => row.id === 'codex')!; const fake = fakeDeps();
    fake.files.set('/home/fake/.codex/config.toml', 'model = "gpt-new"');
    fake.setOutput('{"models":[{"slug":"gpt-new"}]}');
    const catalog = await def.discoverModels!({ context }, { deps: fake.deps });
    fake.files.set('/home/fake/.codex/config.toml', 'model = "gpt-other"');
    expect(await def.resolveDefaultModel!({ context, catalog }, { deps: fake.deps })).toEqual({ status: 'unresolved', reason: 'Launch configuration changed; refresh the catalog.' });
    const resumed = { ...context, resumeSessionId: 'session-1' };
    const latest = await def.discoverModels!({ context: resumed }, { deps: fake.deps });
    expect(await def.resolveDefaultModel!({ context: resumed, catalog: latest }, { deps: fake.deps })).toEqual({ status: 'unresolved', reason: 'Resumed session model metadata is required.' });
  });
});


describe('launch compatibility and cache recovery', () => {
  it('opts into a first concrete launch model without changing the default policy', async () => {
    const fake = fakeDeps();
    const def = cliPort();
    fake.setOutput('provider/preferred\nprovider/alternate\n');
    const policyContext = { ...context, launchPolicy: 'preserve-or-first-concrete' as const };
    await expect(resolveModelForLaunch({ def, context }, { deps: fake.deps })).rejects.toThrow('pick a concrete model');
    expect((await resolveModelForLaunch({ def, context: policyContext }, { deps: fake.deps })).model).toBe('provider/preferred');
    expect((await resolveModelForLaunch({
      def, context: { ...policyContext, model: 'provider/alternate' },
    }, { deps: fake.deps })).model).toBe('provider/alternate');
    await expect(resolveModelForLaunch({
      def, context: { ...policyContext, resumeSessionId: 'resumed' },
    }, { deps: fake.deps })).rejects.toThrow('Resumed session model metadata is required');
  });

  it('preserves a catalog alias in argv selection while retaining its resolved model as evidence', async () => {
    const fake = fakeDeps();
    const def = {
      fallbackModels: [
        { id: 'stable-alias', label: 'Alias', identityKind: 'alias' as const, resolvedId: 'provider/concrete' },
        { id: 'provider/concrete', label: 'Concrete' },
      ],
    };
    const pinned = { ...context, model: 'stable-alias' };
    expect((await resolveModelForLaunch({ def, context: pinned }, { deps: fake.deps })).model).toBe('provider/concrete');
    expect(await resolveModelForLaunch({
      def, context: { ...pinned, launchPolicy: 'preserve-or-first-concrete' },
    }, { deps: fake.deps })).toMatchObject({ model: 'stable-alias', resolution: { id: 'provider/concrete' } });
  });

  it('validates a provider-qualified OpenCode model with the selected launch environment', async () => {
    const fake = fakeDeps();
    const def = AGENT_DEFS.find(row => row.id === 'opencode')!;
    fake.deps.process.run = async ({ context: { env } }) => {
      if (env.OPENCODE_CONFIG === '/blocked.json') throw new Error('provider error may contain a secret');
      return { stdout: env.OPENCODE_CONFIG === '/approved.json' ? 'example/free\n' : 'other/model\n', stderr: '' };
    };
    const select = (config: string, model: string) => resolveModelForLaunch({
      def, context: { ...context, env: { ...context.env, OPENCODE_CONFIG: config }, model },
    }, { deps: fake.deps });
    expect((await select('/approved.json', 'example/free')).model).toBe('example/free');
    await expect(select('/approved.json', 'example/missing')).rejects.toThrow('model is unavailable');
    await expect(select('/other.json', 'example/free')).rejects.toThrow('provider is missing');
    await expect(select('/blocked.json', 'example/free')).rejects.toThrow('could not load the model catalog');
  });

  it('launches a listed OpenCode model from an expired list without waiting for the refresh', async () => {
    const fake = fakeDeps();
    const def = AGENT_DEFS.find(row => row.id === 'opencode')!;
    let held: Promise<void> | undefined;
    fake.deps.process.run = async ({ args }) => {
      if (args[0] === 'models') await held;
      return { stdout: 'example/free\n', stderr: '' };
    };
    const select = () => resolveModelForLaunch({ def, context: { ...context, model: 'example/free' } }, { deps: fake.deps });
    await select();
    fake.advance(MODEL_CATALOG_TTL_MS);
    let release!: () => void;
    held = new Promise<void>(resolve => { release = resolve; });
    expect(await select()).toMatchObject({ model: 'example/free', catalog: { freshness: 'stale' } });
    release();
  });

  it('passes an explicit unlisted custom model unchanged unless the definition disables custom models', async () => {
    const fake = fakeDeps();
    const def = { ...cliPort(), supportsCustomModel: true };
    const launchContext = { ...context, model: 'private/model-2026' };
    const result = await resolveModelForLaunch({ def, context: launchContext }, { deps: fake.deps });
    expect(result.model).toBe('private/model-2026');
    // RuntimeAgentDef documents omitted supportsCustomModel as allowing custom input.
    expect((await resolveModelForLaunch({ def: cliPort(), context: launchContext }, { deps: fake.deps })).model).toBe('private/model-2026');
    await expect(resolveModelForLaunch({ def: { ...def, supportsCustomModel: false }, context: launchContext }, { deps: fake.deps })).rejects.toThrow('no concrete model evidence');
    const kept = { ...def, supportsCustomModel: false, keepsSavedModel: true };
    expect((await resolveModelForLaunch({ def: kept, context: launchContext }, { deps: fake.deps })).model).toBe('private/model-2026');
  });
  it('starts a saved unlisted id with a saved effort level while the list is live', async () => {
    const fake = fakeDeps();
    const def = { ...cliPort(), supportsCustomModel: true, reasoningOptions: [{ id: 'high', label: 'High' }] };
    const result = await resolveModelForLaunch({ def, context: { ...context, model: 'private/retired' }, effort: 'high' }, { deps: fake.deps });
    expect(result).toMatchObject({ model: 'private/retired', effort: 'high' });
  });
  it('passes a saved id through a failed probe only when free text or saved ids are allowed', async () => {
    const fake = fakeDeps(); fake.fail(new Error('offline'));
    const def = { ...cliPort(), supportsCustomModel: false };
    const launchContext = { ...context, model: 'saved-v9' };
    await expect(resolveModelForLaunch({ def, context: launchContext }, { deps: fake.deps })).rejects.toThrow();
    const kept = { ...def, keepsSavedModel: true };
    expect((await resolveModelForLaunch({ def: kept, context: launchContext }, { deps: fake.deps })).model).toBe('saved-v9');
  });
  it('uses static host models and the configured default when discovery ports are absent', async () => {
    const fake = fakeDeps();
    const def = { id: 'host', fallbackModels: [{ id: 'host-first', label: 'First' }, { id: 'host-second', label: 'Second' }], defaultModelEnvVar: 'HOST_MODEL' };
    expect((await resolveModelForLaunch({ def, context }, { deps: fake.deps })).model).toBe('host-first');
    expect((await resolveModelForLaunch({ def, context: { ...context, env: { HOST_MODEL: 'host-second' } } }, { deps: fake.deps })).model).toBe('host-second');
    expect((await resolveModelForLaunch({ def, context: { ...context, model: 'host-second' } }, { deps: fake.deps })).model).toBe('host-second');
    expect((await resolveModelForLaunch({ def, context: { ...context, env: { HOST_MODEL: 'host-configured-unlisted' } } }, { deps: fake.deps })).model).toBe('host-configured-unlisted');
    expect(fake.calls).toBe(0);
  });
  it('fills either missing discovery port independently and preserves a host-supplied implementation', async () => {
    const fake = fakeDeps();
    const staticDef = { fallbackModels: [{ id: 'host-model', label: 'Host Model' }] };
    const discoveryOnly = { ...staticDef, discoverModels: modelDiscoveryForDef(staticDef).discoverModels };
    expect((await resolveModelForLaunch({ def: discoveryOnly, context }, { deps: fake.deps })).model).toBe('host-model');
    let receivedModels: string[] = [];
    const resolutionOnly = { ...staticDef, async resolveDefaultModel({ catalog }: Parameters<ReturnType<typeof modelDiscoveryForDef>['resolveDefaultModel']>[0]) {
      receivedModels = catalog.models.map(row => row.id);
      return { status: 'resolved' as const, id: 'host-configured', source: 'config-file' as const, resolvedAt: '2026-10-07T00:00:00.000Z', launchFingerprint: catalog.launchFingerprint };
    } };
    expect((await resolveModelForLaunch({ def: resolutionOnly, context }, { deps: fake.deps })).model).toBe('host-configured');
    expect(receivedModels).toEqual(['host-model']);
    expect(fake.calls).toBe(0);
  });
  it('resolves a cached default immediately while one background refresh is pending', async () => {
    const fake = fakeDeps();
    const port = createAgentModelDiscovery('test-cli', { args: ['models'], fallbackModels: () => [],
      parse: ({ stdout }) => parseLineSeparatedModels({ stdout: stdout.replace(/^Default model:.*\n/gm, '') }) });
    // Config-free CLI defaults are carried in native metadata rather than inferred from order.
    fake.setOutput('Default model: provider/model-new\nprovider/model-new\n');
    await port.discoverModels({ context }, { deps: fake.deps });
    fake.advance(MODEL_CATALOG_TTL_MS);
    let finish!: (result: { stdout: string; stderr: string }) => void;
    let refreshes = 0;
    fake.deps.process.run = () => { refreshes++; return new Promise(resolve => { finish = resolve; }); };
    try {
      const results = await Promise.all([1, 2].map(() => resolveModelForLaunch({ def: port, context }, { deps: fake.deps })));
      expect(results.map(row => row.model)).toEqual(['provider/model-new', 'provider/model-new']);
      expect(results[0]!.catalog.freshness).toBe('stale');
      expect(refreshes).toBe(1);
    } finally {
      finish({ stdout: 'Default model: provider/model-next\nprovider/model-next\n', stderr: '' });
      await Promise.all([...fake.deps.cache.values()].map(entry => entry.pending));
    }
    expect((await port.discoverModels({ context }, { deps: fake.deps })).models.map(row => row.id)).toEqual(['provider/model-next']);
  }, 200);
  for (const id of ['codex', 'opencode', 'claude', 'codebuddy']) {
    it(id === 'opencode' ? 'requires a live free model despite a cached OpenCode default' : `starts a cold ${id} run from its disk cache while native discovery refreshes`, async () => {
      const fake = fakeDeps(); const def = AGENT_DEFS.find(row => row.id === id)!;
      const model = id === 'opencode' ? 'openai/gpt-cached' : 'gpt-cached';
      const configPath = id === 'codex' ? '/home/fake/.codex/config.toml' : id === 'opencode' ? '/home/fake/.config/opencode/opencode.json' : id === 'claude' ? '/home/fake/.claude/settings.json' : '/home/fake/.codebuddy/settings.json';
      const diskPath = id === 'codex' ? '/home/fake/.codex/models_cache.json' : id === 'opencode' ? '/home/fake/.cache/opencode/models.json' : id === 'claude' ? '/home/fake/.claude.json' : '/home/fake/.codebuddy/settings.json';
      fake.files.set(configPath, id === 'codex' ? 'model = "gpt-cached"' : JSON.stringify({ model }));
      fake.files.set(diskPath, id === 'codex' ? '{"models":[{"slug":"gpt-cached"}]}' : id === 'opencode' ? '{"openai":{"models":{"gpt-cached":{}}}}' : JSON.stringify({ model, additionalModelOptionsCache: [{ value: model }] }));
      if (id === 'opencode') {
        fake.setOutput(model + '\nopencode/live-free\n');
        const result = await resolveModelForLaunch({ def, context }, { deps: fake.deps });
        expect(result.model).toBe('opencode/live-free');
        expect(result.catalog.source).toBe('cli');
        expect(result.catalog.freshness).toBe('fresh');
        return;
      }
      let finish!: (result: { stdout: string; stderr: string }) => void;
      fake.deps.process.run = () => new Promise(resolve => { finish = resolve; });
      try {
        const result = await resolveModelForLaunch({ def, context }, { deps: fake.deps });
        expect(result.model).toBe(model);
        expect(result.catalog.source).toBe('cli-cache');
        expect(result.catalog.freshness).toBe('stale');
      } finally {
        const stdout = id === 'codex' ? '{"models":[{"slug":"gpt-cached"}]}' : JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: { models: [{ value: model, resolvedModel: model }] } } });
        finish({ stdout, stderr: '' });
        await Promise.all([...fake.deps.cache.values()].map(entry => entry.pending));
      }
    }, 200);
  }
  it('starts a run from the disk cache without waiting for a refresh another caller started', async () => {
    const fake = fakeDeps(); const def = AGENT_DEFS.find(row => row.id === 'codex')!;
    fake.files.set('/home/fake/.codex/config.toml', 'model = "gpt-cached"');
    fake.files.set('/home/fake/.codex/models_cache.json', '{"models":[{"slug":"gpt-cached"}]}');
    let finish!: (result: { stdout: string; stderr: string }) => void;
    fake.deps.process.run = () => new Promise(resolve => { finish = resolve; });
    const scan = def.discoverModels!({ context }, { deps: fake.deps });
    await vi.waitFor(() => expect(finish).toBeDefined());
    try {
      const result = await resolveModelForLaunch({ def, context }, { deps: fake.deps });
      expect(result.catalog.source).toBe('cli-cache');
      expect(result.model).toBe('gpt-cached');
    } finally {
      finish({ stdout: '{"models":[{"slug":"gpt-live"}]}', stderr: '' });
    }
    // The scan itself still gets live rows, and they replace the disk copy.
    expect((await scan).models.map(row => row.id)).toEqual(['gpt-live']);
    expect((await def.discoverModels!({ context }, { deps: fake.deps })).source).not.toBe('cli-cache');
  }, 200);
  it('runs a launching agent\'s probe before the checks already queued for others', async () => {
    const schedule = createProbeScheduler({});
    const order: string[] = [];
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const running = schedule({ work: () => blocked });
    const other = inAgentScope({ agentId: 'other', work: () => schedule({ work: async () => { order.push('other'); } }) });
    const catalog = offlineSnapshot({ fingerprint: 'f', now: 0, fallback: [{ id: 'model-new', label: 'Model New' }] });
    const def = { id: 'chosen', discoverModels: async () => { await schedule({ work: async () => { order.push('chosen'); } }); return catalog; } };
    const launch = resolveModelForLaunch({ def, context: { ...context, model: 'model-new' } }, { deps: fakeDeps().deps });
    release();
    await Promise.all([running, other, launch]);
    expect(order).toEqual(['chosen', 'other']);
  });
  it('bounds a cold wait without any cache and aborts its effect', async () => {
    vi.useFakeTimers();
    const fake = fakeDeps(); let aborted = false;
    fake.deps.process.run = ({ signal }) => new Promise(() => { signal.addEventListener('abort', () => { aborted = true; }); });
    try {
      const result = cliPort().discoverModels({ context }, { deps: fake.deps });
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await result).freshness).toBe('offline-fallback');
      expect(aborted).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  for (const id of ['codex', 'opencode']) {
    it(`${id} listing timeout leaves time and a live signal for disk-cache recovery`, async () => {
      vi.useFakeTimers();
      const fake = fakeDeps(); const def = AGENT_DEFS.find(row => row.id === id)!;
      const path = id === 'codex' ? '/home/fake/.codex/models_cache.json' : '/home/fake/.cache/opencode/models.json';
      fake.files.set(path, id === 'codex' ? '{"models":[{"slug":"gpt-cached"}]}' : '{"openai":{"models":{"gpt-cached":{"name":"Cached GPT"}}}}');
      let listingSignal!: AbortSignal; let cacheAborted: boolean | undefined;
      fake.deps.process.run = ({ signal }) => { listingSignal = signal; return new Promise(() => {}); };
      fake.deps.fs.read = async (file, { signal }) => { if (file === path) cacheAborted = signal.aborted; return fake.files.get(file) ?? null; };
      try {
        const result = def.discoverModels!({ context }, { deps: fake.deps, force: true });
        await vi.advanceTimersByTimeAsync(8_000);
        // Do not await a hung result: assert the fallback was reached within the inner budget.
        expect(cacheAborted).toBe(false);
        expect(listingSignal.aborted).toBe(true);
        const catalog = await result;
        expect(catalog.source).toBe('cli-cache');
        expect(catalog.models.map(row => row.id)).toEqual([id === 'codex' ? 'gpt-cached' : 'openai/gpt-cached']);
      } finally { await vi.runAllTimersAsync(); vi.useRealTimers(); }
    });
  }
});

describe('parser fixtures', () => {
  it('retains Codex display names, variants and per-model reasoning', () => {
    expect(parseCodexDebugModels({ stdout: '{"models":[{"slug":"gpt-new","display_name":"GPT New","supported_reasoning_levels":[{"effort":"ultra"}]},{"slug":"hidden","visibility":"hide"}]}' })?.filter((row) => row.id !== 'default')).toEqual([{ id: 'gpt-new', label: 'GPT New', reasoning: [{ id: 'ultra', label: 'Ultra' }] }]);
  });
  it('parses agy and OpenCode output without progress text', () => {
    expect(parseAgyModels({ stdout: 'Fetching available models...\nmodel-new\tModel New\n' })?.filter((row) => row.id !== 'default')).toEqual([{ id: 'model-new', label: 'Model New' }]);
    expect(parseLineSeparatedModels({ stdout: 'provider/model-new\nprovider/model-next\n' }).filter((row) => row.id !== 'default').map((row) => row.id)).toEqual(['provider/model-new', 'provider/model-next']);
  });
  it('parses the authoritative Pi RPC state', () => {
    expect(parsePiRpcMetadata({ stdout: '{"type":"response","command":"get_available_models","success":true,"data":{"models":[{"provider":"openai","id":"gpt-new","name":"GPT New"}]}}\n{"type":"response","command":"get_state","success":true,"data":{"model":{"provider":"openai","id":"gpt-new"}}}\n' })).toEqual({ models: [{ id: 'openai/gpt-new', label: 'GPT New', identityKind: 'concrete', provider: 'openai' }], defaultSelectionId: 'openai/gpt-new', source: 'rpc', coverage: 'account' });
  });
  it('keeps Grok gateway rows as routing modes and provider-qualified IDs', () => {
    expect(parseGrokBuildModels({ stdout: 'Default model: vercel-ai-gateway\n- vercel-ai-gateway\n• xai/grok-new\nYou are not authenticated\n' }).filter((row) => row.id !== 'default')).toEqual([{ id: 'vercel-ai-gateway', label: 'vercel-ai-gateway', identityKind: 'routing-mode' }, { id: 'xai/grok-new', label: 'xai/grok-new', identityKind: 'concrete' }]);
  });
  it('retains Claude alias evidence and context-window variants', () => {
    const parsed = parseClaudeInitializeMetadata({ stdout: '{"type":"control_response","response":{"subtype":"success","response":{"models":[{"value":"opus","resolvedModel":"claude-opus-new[1m]","displayName":"Claude Opus New"}]}}}' });
    expect(parsed?.models).toEqual([{ id: 'opus', label: 'Claude Opus New', identityKind: 'alias', resolvedId: 'claude-opus-new[1m]' }, { id: 'claude-opus-new[1m]', label: 'Claude Opus New', identityKind: 'concrete' }]);
  });
  it('labels the Claude native default with its exact resolved ID, including the context variant', async () => {
    const fake = fakeDeps();
    fake.setOutput(JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: { models: [
      { value: 'default', resolvedModel: 'claude-opus-5-5[1m]', displayName: 'Default (recommended)' },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Claude Sonnet 5' },
    ] } } }));
    const def = AGENT_DEFS.find(row => row.id === 'claude')!;
    const catalog = await def.discoverModels!({ context }, { deps: fake.deps });
    expect(catalog.models).toEqual([
      // Each row carries the level Claude Code runs it at without --effort (model-config docs):
      // medium for the 5.5 generation, high for an older model such as Sonnet 5.
      { id: 'claude-opus-5-5[1m]', label: 'claude-opus-5-5[1m]', identityKind: 'concrete', defaultReasoning: 'medium' },
      { id: 'sonnet', label: 'Claude Sonnet 5', identityKind: 'alias', resolvedId: 'claude-sonnet-5', defaultReasoning: 'high' },
      { id: 'claude-sonnet-5', label: 'Claude Sonnet 5', identityKind: 'concrete', defaultReasoning: 'high' },
    ]);
    expect(await def.resolveDefaultModel!({ context, catalog }, { deps: fake.deps })).toEqual({
      status: 'resolved', id: 'claude-opus-5-5[1m]', selectionId: 'claude-opus-5-5[1m]', source: 'rpc',
      resolvedAt: '1970-01-01T00:00:00.000Z', launchFingerprint: catalog.launchFingerprint,
    });
  });
  it('does not guess a concrete Claude default when initialize omits resolved evidence', () => {
    expect(parseClaudeInitializeMetadata({ stdout: '{"type":"control_response","response":{"subtype":"success","response":{"models":[{"value":"default","displayName":"Default (recommended)"}]}}}' })).toEqual({ models: [], source: 'rpc', coverage: 'account' });
  });
});

it('serializes distinct CLI catalogs even when both requests start together', async () => {
  const fake = fakeDeps();
  const port = cliPort();
  let finish!: () => void; let started!: () => void;
  const blocked = new Promise<void>(resolve => { finish = resolve; });
  const ready = new Promise<void>(resolve => { started = resolve; });
  let calls = 0; let active = 0; let peak = 0;
  fake.deps.process.run = async () => {
    const number = ++calls; peak = Math.max(peak, ++active); started();
    if (number === 1) await blocked;
    active--; return { stdout: `provider/model-${number}\n`, stderr: '' };
  };
  const first = port.discoverModels({ context }, { deps: fake.deps });
  const second = port.discoverModels({ context: { ...context, executable: '/other-cli' } }, { deps: fake.deps });
  await ready;
  finish();
  const catalogs = await Promise.all([first, second]);
  expect(peak).toBe(1);
  expect(calls).toBe(2);
  expect(catalogs.map(catalog => catalog.models[0]?.id)).toEqual(['provider/model-1', 'provider/model-2']);
});
