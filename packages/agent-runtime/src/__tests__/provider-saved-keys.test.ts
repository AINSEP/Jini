/** Keys a person saved for a CLI: precedence, isolation, failures and fingerprints. All values are fake. */
import { describe, expect, it, vi } from 'vitest';
import {
  createProviderEnvPolicy, createProviderEnvResolver, ProviderEnvError, type ProviderEnvMap, type SavedProviderKeySource,
} from '../provider-env.js';
import { createNativeAgentRuntime } from '../native-runtime.js';
import { BUILT_IN_PROVIDER_KEY_TABLES } from '../provider-keys.js';
import { AGENT_DEFS } from '../registry.js';
import { createAgentRuntimeBindings } from '../runtime-port-bindings.js';
import { offlineDiscoveryDeps } from '../defs/__tests__/discovery-fakes.js';

const NAME = 'GOOGLE_GENERATIVE_AI_API_KEY';
const saved = 'fake-saved-000';
const exported = 'fake-exported-111';
const other = 'fake-other-222';

function store(initial: Record<string, ProviderEnvMap> = { opencode: { [NAME]: saved } }) {
  const rows = { ...initial };
  const read = vi.fn<SavedProviderKeySource>(async ({ agentId, names }) =>
    Object.fromEntries(names.flatMap(name => rows[agentId]?.[name] === undefined ? [] : [[name, rows[agentId]![name]]])));
  return { rows, read };
}

function resolver(optional: Parameters<typeof createProviderEnvResolver>[1], { env = {}, keys = {} }: {
  env?: ProviderEnvMap; keys?: Record<string, string[]>;
} = {}) {
  return createProviderEnvResolver({ cliProviderKeys: keys, baseEnv: {}, loginShell: async () => env }, optional);
}

describe('saved provider keys', () => {
  it('declares the same tables on the definitions as the resolver uses', () => {
    const declared = AGENT_DEFS.flatMap(def => def.providerKeys ? [[def.id, def.providerKeys]] : []);
    const known = Object.entries(BUILT_IN_PROVIDER_KEY_TABLES).filter(([id]) => AGENT_DEFS.some(def => def.id === id));
    expect(Object.fromEntries(declared)).toEqual(Object.fromEntries(known));
  });

  it('gives the saved key to its own CLI without an opt-in, over the login shell', async () => {
    const { read } = store();
    const env = resolver({ savedKeys: read }, { env: { [NAME]: exported }, keys: { opencode: [NAME], codex: ['EXAMPLE_API_KEY'] } });
    const result = await env.resolve({});
    expect(result.values.opencode).toEqual({ [NAME]: saved });
    expect(result.values.codex).toEqual({});
    expect((await env.credentialEnv({ agentId: 'claude' })).env).toEqual({});
    expect(read.mock.calls.every(([call]) => ['opencode', 'opencode-acp'].includes(call.agentId))).toBe(true);
    expect(process.env[NAME]).not.toBe(saved);
    expect(JSON.stringify(result.diagnostics)).not.toContain(saved);
  });

  it('applies a replaced or removed key to the next call, and changes the fingerprint', async () => {
    const { rows, read } = store();
    const env = resolver({ savedKeys: read }, { env: { [NAME]: exported }, keys: { opencode: [NAME] } });
    const first = await env.credentialEnv({ agentId: 'opencode' });
    expect((await env.credentialEnv({ agentId: 'opencode' })).fingerprint).toBe(first.fingerprint);
    rows.opencode = { [NAME]: other };
    const second = await env.credentialEnv({ agentId: 'opencode' });
    expect(second.env).toEqual({ [NAME]: other });
    delete rows.opencode;
    const third = await env.credentialEnv({ agentId: 'opencode' });
    expect(third.env).toEqual({ [NAME]: exported });
    expect(new Set([first.fingerprint, second.fingerprint, third.fingerprint]).size).toBe(3);
    expect(first.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(first.fingerprint).not.toContain(saved);
  });

  it.each([
    ['rejects', (async () => { throw new Error(`cannot open ${saved}`); }) as SavedProviderKeySource],
    ['never answers', (() => new Promise(() => {})) as SavedProviderKeySource],
  ])('passes no other key, and says why, when the store %s', async (_name, savedKeys) => {
    const env = resolver({ savedKeys, savedKeyTimeoutMs: 20 }, { env: { [NAME]: exported, GEMINI_API_KEY: other }, keys: { opencode: [NAME, 'GEMINI_API_KEY'] } });
    const result = await env.credentialEnv({ agentId: 'opencode' });
    expect(result.env).toEqual({});
    expect(result.diagnostics).toEqual([expect.objectContaining({ code: 'PROVIDER_ENV_SAVED_KEY_UNREADABLE', name: NAME })]);
    expect(JSON.stringify(result)).not.toContain(saved);
    const thrown = await env.credentialEnv({ agentId: 'opencode' }, { strict: true }).catch(error => error);
    expect(thrown).toBeInstanceOf(ProviderEnvError);
    expect(thrown.message).not.toContain(saved);
  });

  it('keeps a saved name the inherited policy blocks, under its own policy, but never an engine or proxy name', async () => {
    const inherited = createProviderEnvPolicy({ deniedPrefixes: ['GOOGLE_'] });
    const { read } = store();
    const blocked = await resolver({ savedKeys: read, policy: inherited }).credentialEnv({ agentId: 'opencode' });
    expect(blocked.env).toEqual({});
    expect(blocked.diagnostics.map(item => item.code)).toEqual(['PROVIDER_ENV_NAME_NOT_ALLOWED']);
    const allowed = resolver({ savedKeys: read, policy: inherited, savedKeyPolicy: createProviderEnvPolicy() }, { keys: { opencode: [NAME] } });
    expect(await allowed.credentialEnv({ agentId: 'opencode' }, { strict: true })).toMatchObject({ env: { [NAME]: saved } });
    const loose = { ...createProviderEnvPolicy(), deniedPrefixes: [] };
    const engine = resolver({ savedKeys: async () => ({ JINI_X_API_KEY: saved }), savedKeyPolicy: loose, providerKeys: {
      opencode: [{ providerId: 'x', envName: 'JINI_X_API_KEY', label: 'X', helpUrl: '' }],
    } });
    expect((await engine.credentialEnv({ agentId: 'opencode' })).env).toEqual({});
  });

  it('passes an opted-in GEMINI_API_KEY under the name OpenCode reads, and never maps GOOGLE_API_KEY', async () => {
    const env = resolver({}, { env: { GEMINI_API_KEY: exported, GOOGLE_API_KEY: other }, keys: { opencode: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], codex: ['GEMINI_API_KEY'] } });
    const { values, fingerprints } = await env.resolve({});
    expect(values.opencode).toEqual({ GEMINI_API_KEY: exported, GOOGLE_API_KEY: other, [NAME]: exported });
    expect(values.codex).toEqual({ GEMINI_API_KEY: exported });
    expect(fingerprints).toBeUndefined();
    const runtime = createNativeAgentRuntime({ env: {} });
    const bindings = createAgentRuntimeBindings({ runtime });
    const run = (agentId: string, child: Record<string, string>) => bindings.launch.applyEnv({ env: child, launch: { childPathPrepend: [] }, agentId });
    expect(run('opencode', { GEMINI_API_KEY: exported })[NAME]).toBe(exported);
    expect(run('codex', { GEMINI_API_KEY: exported })[NAME]).toBeUndefined();
    expect(run('opencode', { GOOGLE_API_KEY: other })[NAME]).toBeUndefined();
  });

  it('reaches model discovery through the native runtime', async () => {
    const { read } = store();
    const runtime = createNativeAgentRuntime({ env: { [NAME]: exported, PATH: process.env.PATH! } }, { providerEnv: { cliProviderKeys: {}, loginShell: null, savedKeys: read } });
    const seen: Array<string | undefined> = [];
    const deps = { ...offlineDiscoveryDeps(), process: { run: async ({ context }: { context: { env: ProviderEnvMap } }) => {
      seen.push(context.env[NAME]);
      return { stdout: 'google/gemini-example', stderr: '' };
    } } };
    const def = { ...runtime.getAgentDef({ id: 'opencode' })!, bin: 'node', fallbackBins: [] };
    await runtime.probeAgentModels({ def }, { deps });
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'opencode' }), expect.anything());
    expect(new Set(seen)).toEqual(new Set([saved]));
  });
});

it('reads and passes only the selected provider on a multi-provider CLI', async () => {
  const { read } = store({ opencode: { [NAME]: saved, OPENAI_API_KEY: other } });
  const env = resolver({ savedKeys: read }, { keys: { opencode: ['OPENAI_API_KEY', NAME] }, env: { OPENAI_API_KEY: exported } });
  const selected = { agentId: 'opencode', providerId: 'google' };
  const result = await env.credentialEnv(selected);
  expect(result.env).toEqual({ [NAME]: saved });
  expect(read).toHaveBeenCalledWith({ ...selected, names: [NAME] }, expect.anything());
  expect(JSON.stringify(result.diagnostics)).not.toContain(saved);
});

it('reports a missing selected key without exposing unrelated saved values', async () => {
  const { read } = store({ opencode: { OPENAI_API_KEY: other } });
  const env = resolver({ savedKeys: read });
  const selected = { agentId: 'opencode', providerId: 'google' };
  await expect(env.credentialEnv(selected, { strict: true })).rejects.toThrow(/GOOGLE_GENERATIVE_AI_API_KEY/);
});

it('preserves provider identity for shared names and ignores extra store fields', async () => {
  const providerKeys = { example: ['first', 'second'].map(providerId => ({ providerId, label: providerId, envName: NAME, helpUrl: 'https://example.test' })) };
  const env = resolver({ providerKeys, savedKeys: async ({ providerId }) => ({
    [NAME]: providerId === 'first' ? saved : other, UNRELATED_API_KEY: exported,
  }) });
  const target = { agentId: 'example', providerId: 'first', hostEnv: { PATH: 'bin', UNRELATED_API_KEY: other } };
  expect((await env.childEnv(target)).env).toEqual({ PATH: 'bin', [NAME]: saved });
  expect((await env.childEnv({ ...target, providerId: 'second' })).env[NAME]).toBe(other);
  await expect(env.childEnv({ ...target, providerId: 'unknown' }, { strict: true })).rejects.toThrow('no key mapping');
});
