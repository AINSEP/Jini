/** Per-CLI provider-key policy. The first block ports the first consumer's cases (boot hold-out, the name and
 * value predicates, login-shell-then-held resolution, launch env) with neutral names; the rest pin the
 * engine's own guarantees. Every login shell here is a fake: no test spawns a shell. All values are fake. */
import { mkdtemp, mkdir, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  copyProviderEnvironment, createProviderEnvPolicy, createProviderEnvResolver, DEFAULT_PROVIDER_ENV_PATTERNS, holdProviderEnvironment,
  isCredentialEnvName, isProviderEnvNameAllowed, loginShellEnvReader, ProviderEnvError, providerEnvValue, withoutCredentialEnv,
  type LoginShellEnvReader, type ProviderEnvMap, type ProviderEnvSource,
} from '../provider-env.js';
import { readLoginShellEnvironment } from '@jini-ai/platform/child-environment';
import { createNativeAgentRuntime } from '../native-runtime.js';
import { offlineDiscoveryDeps } from '../defs/__tests__/discovery-fakes.js';
import type { DetectedAgent } from '../types.js';

const fake = 'fake-example-key-000';
/** A host that, like the first consumer, also counts bare `_KEY` names and reserves vendor/tooling prefixes. */
const hostPolicy = createProviderEnvPolicy({
  patterns: [/_KEY$/],
  deniedPrefixes: ['HOSTAPP_', 'ANTHROPIC_', 'OPENAI_', 'CODEX_', 'CLAUDE_', 'GOOGLE_', 'GEMINI_', 'AWS_', 'SSH_', 'GIT_', 'PYTHON', 'ELECTRON_', 'NPM_', 'SSL_', 'GITHUB_', 'GH_'],
  deniedNames: ['DATABASE_URL'], deniedSuffixes: ['_ROOT_KEY'],
});
const login = (env: ProviderEnvMap): LoginShellEnvReader => async () => env;
const loginEnv = { EXAMPLE_API_KEY: fake, OTHER_API_KEY: 'fake-other-111', OPENAI_API_KEY: 'fake-openai-222', PATH: '/offline' };

describe('ported cases', () => {
  it('moves only credential-shaped, allowed names out of the live env into a private source', () => {
    const env: Record<string, string | undefined> = { EXAMPLE_API_KEY: fake, OPENAI_API_KEY: 'fake-openai', GH_TOKEN: 'fake-gh', PATH: '/bin', HOSTAPP_AGENT_CONTROL_TOKEN: 'fake-control' };
    const source = holdProviderEnvironment({ env }, { policy: hostPolicy });
    expect(env).toEqual({ OPENAI_API_KEY: 'fake-openai', GH_TOKEN: 'fake-gh', PATH: '/bin', HOSTAPP_AGENT_CONTROL_TOKEN: 'fake-control' });
    expect(source({ names: ['EXAMPLE_API_KEY', 'PATH', 'MISSING_API_KEY', 'OPENAI_API_KEY'] })).toEqual({ EXAMPLE_API_KEY: fake });
    expect(JSON.stringify(env)).not.toContain(fake);
  });

  it('shares one credential-name predicate and a bounded value check', () => {
    expect(isProviderEnvNameAllowed({ name: 'EXAMPLE_API_KEY' }, { policy: hostPolicy })).toBe(true);
    for (const name of ['OPENAI_API_KEY', 'GITHUB_API_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'LD_PRELOAD', 'DYLD_API_KEY', 'SSL_KEY',
      'ELECTRON_API_KEY', 'NPM_TOKEN', 'GIT_TOKEN', 'SSH_KEY', 'HTTP_PROXY', 'X' + 'A'.repeat(130) + '_KEY', 'lower_key', '', 'VAULT_ROOT_KEY', 'DATABASE_URL']) {
      expect(isProviderEnvNameAllowed({ name }, { policy: hostPolicy }), name).toBe(false);
    }
    expect(providerEnvValue({ value: fake })).toBe(fake);
    for (const value of [undefined, 3, '', '   ', 'a\nb', 'a\rb', 'a\0b', 'x'.repeat(4097)]) expect(providerEnvValue({ value })).toBeUndefined();
    expect(providerEnvValue({ value: 'x'.repeat(4096) })).toBe('x'.repeat(4096));
  });

  it('reads only the selected names for the selected agent and never forwards other login variables', async () => {
    const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, baseEnv: {}, loginShell: login(loginEnv) });
    const resolution = await resolver.resolve({});
    expect(resolution).toEqual({ values: { opencode: { EXAMPLE_API_KEY: fake } }, diagnostics: [] });
    expect(JSON.stringify(resolution)).not.toMatch(/fake-other-111|fake-openai-222|offline/);
  });

  it('skips the login shell when nothing is selected', async () => {
    for (const cliProviderKeys of [{}, { opencode: [] }]) {
      const read = vi.fn(login(loginEnv));
      const resolver = createProviderEnvResolver({ cliProviderKeys, baseEnv: {}, loginShell: read });
      expect(await resolver.resolve({})).toEqual({ values: {}, diagnostics: [] });
      expect(read).not.toHaveBeenCalled();
    }
  });

  it('caches nothing, so a rotated key and a changed selection apply on the next call', async () => {
    let current = fake;
    let keys: Record<string, string[]> = { opencode: ['EXAMPLE_API_KEY'] };
    const resolver = createProviderEnvResolver({ cliProviderKeys: () => keys, baseEnv: {}, loginShell: async () => ({ EXAMPLE_API_KEY: current }) });
    expect((await resolver.resolve({})).values).toEqual({ opencode: { EXAMPLE_API_KEY: fake } });
    current = 'fake-example-key-rotated';
    expect((await resolver.resolve({})).values).toEqual({ opencode: { EXAMPLE_API_KEY: 'fake-example-key-rotated' } });
    keys = {};
    expect((await resolver.resolve({})).values).toEqual({});
  });

  it('treats newline, oversize, blank and NUL values as unforwardable and reports only the names', async () => {
    const env = { EXAMPLE_API_KEY: 'line\nbreak', ALPHA_API_KEY: 'x'.repeat(4097), BETA_API_KEY: '   ', NUL_API_KEY: 'a\0b' };
    const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY', 'ALPHA_API_KEY', 'BETA_API_KEY', 'NUL_API_KEY', 'OPENAI_API_KEY'] }, baseEnv: {}, loginShell: login(env) }, { policy: hostPolicy });
    const resolution = await resolver.resolve({});
    expect(resolution.values).toEqual({ opencode: {} });
    expect(resolution.diagnostics.map(item => [item.code, item.name])).toEqual([
      ['PROVIDER_ENV_NAME_NOT_ALLOWED', 'OPENAI_API_KEY'],
      ['PROVIDER_ENV_INVALID_VALUE', 'EXAMPLE_API_KEY'], ['PROVIDER_ENV_INVALID_VALUE', 'ALPHA_API_KEY'],
      ['PROVIDER_ENV_INVALID_VALUE', 'BETA_API_KEY'], ['PROVIDER_ENV_INVALID_VALUE', 'NUL_API_KEY'],
    ]);
    expect(JSON.stringify(resolution)).not.toMatch(/line\\nbreak|xxxxxxxx|a\\u0000b/);
  });

  it('uses the private source only for names the login shell lacks, and not at all when it has them all', async () => {
    const source = vi.fn<ProviderEnvSource>(({ names }) => Object.fromEntries(names.map(name => [name, fake])));
    const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY', 'openai_api_key', 'OPENAI_API_KEY'] }, baseEnv: {}, loginShell: login({}) }, { policy: hostPolicy, source });
    expect((await resolver.resolve({})).values).toEqual({ opencode: { EXAMPLE_API_KEY: fake } });
    expect(source).toHaveBeenCalledWith({ names: ['EXAMPLE_API_KEY'] });
    const covered = vi.fn<ProviderEnvSource>(() => ({}));
    const full = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, baseEnv: {}, loginShell: login(loginEnv) }, { source: covered });
    await full.resolve({});
    expect(covered).not.toHaveBeenCalled();
  });

  it('a throwing login shell or source reads as unset and its error text is not kept', async () => {
    const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, baseEnv: {}, loginShell: async () => { throw new Error('private shell failure ' + fake); } }, { source: () => { throw new Error('private source failure ' + fake); } });
    const resolution = await resolver.resolve({});
    expect(resolution.values).toEqual({ opencode: {} });
    expect(resolution.diagnostics.map(item => item.code)).toEqual(['PROVIDER_ENV_UNSET']);
    expect(JSON.stringify(resolution)).not.toContain(fake);
  });

  it('launch env is the host env plus only the launch-selected names for that agent', async () => {
    const hostEnv = { PATH: '/offline', HOME: '/home/user' };
    const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, baseEnv: hostEnv, loginShell: login(loginEnv) });
    const { env, diagnostics } = await resolver.childEnv({ agentId: 'opencode', hostEnv });
    expect(env).toEqual({ PATH: '/offline', HOME: '/home/user', EXAMPLE_API_KEY: fake });
    expect(diagnostics).toEqual([]);
  });

  it('launch env has no provider names without a selection, and the held source feeds the launch', async () => {
    const source: ProviderEnvSource = ({ names }) => Object.fromEntries(names.map(name => [name, fake]));
    const none = createProviderEnvResolver({ cliProviderKeys: {}, baseEnv: {}, loginShell: login({ PATH: '/offline' }) }, { source });
    expect((await none.childEnv({ agentId: 'opencode', hostEnv: { PATH: '/offline' } })).env).toEqual({ PATH: '/offline' });
    const held = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, baseEnv: {}, loginShell: login({ PATH: '/offline' }) }, { source });
    expect((await held.childEnv({ agentId: 'opencode', hostEnv: { PATH: '/offline' } })).env).toEqual({ PATH: '/offline', EXAMPLE_API_KEY: fake });
  });

  it('drops agent ids that are not known CLIs and names them in a diagnostic', async () => {
    const resolver = createProviderEnvResolver({ cliProviderKeys: { ghost: ['EXAMPLE_API_KEY'], opencode: ['EXAMPLE_API_KEY'] }, baseEnv: {}, loginShell: login(loginEnv) }, { isKnownAgent: ({ agentId }) => agentId === 'opencode' });
    const resolution = await resolver.resolve({});
    expect(resolution.values).toEqual({ opencode: { EXAMPLE_API_KEY: fake } });
    expect(resolution.diagnostics).toEqual([{ code: 'PROVIDER_ENV_UNKNOWN_AGENT', agentId: 'ghost', name: 'EXAMPLE_API_KEY',
      message: 'EXAMPLE_API_KEY is enabled for the "ghost" CLI, which is not a known CLI, so it was not forwarded.' }]);
  });
});

describe('engine guarantees', () => {
  it('an opted-in name reaches only that CLI\'s child env', async () => {
    const hostEnv = { PATH: '/bin' };
    const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, baseEnv: hostEnv, loginShell: login(loginEnv) });
    expect((await resolver.childEnv({ agentId: 'opencode', hostEnv })).env).toEqual({ PATH: '/bin', EXAMPLE_API_KEY: fake });
    for (const agentId of ['codex', 'claude', 'gemini']) {
      expect((await resolver.childEnv({ agentId, hostEnv })).env, agentId).toEqual({ PATH: '/bin' });
    }
  });

  it('a non-opted name never reaches any child, even when the host env still carries it', async () => {
    const hostEnv = { PATH: '/bin', OTHER_API_KEY: 'fake-other-111', example_token: 'fake-lower-333', DEPLOY_SECRET: 'fake-secret-444' };
    const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, baseEnv: hostEnv, loginShell: login(loginEnv) }, { source: copyProviderEnvironment({ env: hostEnv }) });
    for (const agentId of ['opencode', 'codex']) {
      const { env } = await resolver.childEnv({ agentId, hostEnv });
      expect(JSON.stringify(env), agentId).not.toMatch(/fake-other-111|fake-lower-333|fake-secret-444|fake-openai-222/);
    }
  });

  it('the login-shell value wins over the private map', async () => {
    const source = vi.fn<ProviderEnvSource>(() => ({ EXAMPLE_API_KEY: 'fake-held-555' }));
    const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, baseEnv: {}, loginShell: login({ EXAMPLE_API_KEY: fake }) }, { source });
    expect((await resolver.credentialEnv({ agentId: 'opencode' })).env).toEqual({ EXAMPLE_API_KEY: fake });
    expect(source).not.toHaveBeenCalled();
    // An unforwardable login value does not shadow a good held one.
    const shadowed = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, baseEnv: {}, loginShell: login({ EXAMPLE_API_KEY: '  ' }) }, { source });
    expect((await shadowed.credentialEnv({ agentId: 'opencode' })).env).toEqual({ EXAMPLE_API_KEY: 'fake-held-555' });
  });

  it('a missing opted-in name gives a specific diagnostic naming the variable, and strict mode throws it', async () => {
    const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY', 'SECOND_API_KEY'] }, baseEnv: {}, loginShell: login({ SECOND_API_KEY: 'fake-second-666' }) }, { source: () => ({}) });
    const message = 'EXAMPLE_API_KEY is enabled for the "opencode" CLI but has no value in the login shell or the host environment. '
      + 'Export EXAMPLE_API_KEY in your shell profile (for example ~/.zshrc or ~/.bash_profile) or set it before starting the host, then retry.';
    const lenient = await resolver.credentialEnv({ agentId: 'opencode' });
    expect(lenient.env).toEqual({ SECOND_API_KEY: 'fake-second-666' });
    expect(lenient.diagnostics).toEqual([{ code: 'PROVIDER_ENV_UNSET', agentId: 'opencode', name: 'EXAMPLE_API_KEY', message }]);
    const thrown = await resolver.childEnv({ agentId: 'opencode', hostEnv: {} }, { strict: true }).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(ProviderEnvError);
    expect(thrown).toMatchObject({ name: 'ProviderEnvError', code: 'PROVIDER_ENV_UNSET', message: '[PROVIDER_ENV_UNSET] ' + message });
    expect(String((thrown as Error).message)).not.toContain('fake-second-666');
    await expect(resolver.credentialEnv({ agentId: 'codex' }, { strict: true })).resolves.toEqual({ env: {}, diagnostics: [] });
  });

  it('an invalid value is diagnosed by name with what is wrong, never the value', async () => {
    const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, baseEnv: {}, loginShell: null }, { source: () => ({ EXAMPLE_API_KEY: 'fake\nvalue' }) });
    expect((await resolver.resolve({})).diagnostics[0]?.message).toBe('EXAMPLE_API_KEY is enabled for the "opencode" CLI but its value cannot be forwarded: '
      + 'it is blank, longer than 4096 characters, or contains a line break or NUL. Fix the exported value, then retry.');
  });

  it('never echoes a selection entry or agent id that is not shaped like a name, in case a value was pasted there', async () => {
    const pasted = 'sk fake/pasted+777';
    const overlong = 'X' + 'A'.repeat(130) + '_KEY';
    const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: [pasted, overlong], [pasted]: ['EXAMPLE_API_KEY'] }, baseEnv: {}, loginShell: login(loginEnv) }, { isKnownAgent: ({ agentId }) => agentId === 'opencode' });
    const { diagnostics } = await resolver.resolve({});
    expect(diagnostics.map(item => [item.code, item.name])).toEqual([['PROVIDER_ENV_NAME_NOT_ALLOWED', null], ['PROVIDER_ENV_NAME_NOT_ALLOWED', null], ['PROVIDER_ENV_UNKNOWN_AGENT', 'EXAMPLE_API_KEY']]);
    expect(diagnostics[1]?.message).not.toContain(overlong);
    expect(diagnostics.map(item => item.message).join('\n')).not.toContain(pasted);
    expect(diagnostics[0]?.message).toBe('An entry that is not an environment variable name is enabled for the "opencode" CLI but is not an allowed provider credential name '
      + 'under the host\'s policy (upper-case, credential-shaped, and not an engine, loader or proxy variable), so it was not forwarded.');
    expect(diagnostics[2]?.message).toBe('EXAMPLE_API_KEY is enabled for a CLI whose id is not shown (it is not shaped like an agent id), which is not a known CLI, so it was not forwarded.');
  });

  it('caps names per CLI and diagnoses each name over the cap', async () => {
    const policy = createProviderEnvPolicy({ maxNamesPerAgent: 1 });
    const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY', 'EXAMPLE_API_KEY', 'OTHER_API_KEY'] }, baseEnv: {}, loginShell: login(loginEnv) }, { policy });
    const resolution = await resolver.resolve({});
    expect(resolution.values).toEqual({ opencode: { EXAMPLE_API_KEY: fake } });
    expect(resolution.diagnostics).toEqual([{ code: 'PROVIDER_ENV_TOO_MANY_NAMES', agentId: 'opencode', name: 'OTHER_API_KEY',
      message: 'OTHER_API_KEY is enabled for the "opencode" CLI but exceeds the limit of 1 provider keys per CLI, so it was not forwarded.' }]);
  });

  it('resolve can be narrowed to some agents', async () => {
    const read = vi.fn(login(loginEnv));
    const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'], codex: ['OTHER_API_KEY'] }, baseEnv: { PATH: '/bin' }, loginShell: read });
    expect((await resolver.resolve({}, { agentIds: ['codex'] })).values).toEqual({ codex: { OTHER_API_KEY: 'fake-other-111' } });
    expect(read).toHaveBeenCalledWith({ baseEnv: { PATH: '/bin' } });
  });

  it('builds policies from defaults plus host additions, and rejects stateful or nonsensical settings', () => {
    expect(DEFAULT_PROVIDER_ENV_PATTERNS.map(String)).toEqual(['/_API_KEY$/', '/_TOKEN$/', '/_SECRET$/']);
    const defaults = createProviderEnvPolicy();
    expect(['EXAMPLE_API_KEY', 'EXAMPLE_TOKEN', 'EXAMPLE_SECRET'].every(name => isProviderEnvNameAllowed({ name }, { policy: defaults }))).toBe(true);
    expect(['EXAMPLE_KEY', 'JINI_DAEMON_TOKEN', 'NODE_AUTH_TOKEN', 'LD_TOKEN', 'DYLD_TOKEN', 'ALL_PROXY'].some(name => isProviderEnvNameAllowed({ name }))).toBe(false);
    const only = createProviderEnvPolicy({ patterns: [/_PAT$/], replaceDefaultPatterns: true, deniedNames: ['BLOCKED_PAT'], deniedSuffixes: ['_X_PAT'] });
    expect(only.patterns.map(String)).toEqual(['/_PAT$/']);
    expect(isProviderEnvNameAllowed({ name: 'REPO_PAT' }, { policy: only })).toBe(true);
    expect(isProviderEnvNameAllowed({ name: 'EXAMPLE_API_KEY' }, { policy: only })).toBe(false);
    expect(isProviderEnvNameAllowed({ name: 'BLOCKED_PAT' }, { policy: only })).toBe(false);
    expect(isProviderEnvNameAllowed({ name: 'ONE_X_PAT' }, { policy: only })).toBe(false);
    expect(() => createProviderEnvPolicy({ patterns: [/_KEY$/g] })).toThrow(new TypeError('Provider env pattern /_KEY$/g must not use the g or y flag: RegExp.test would then skip matching names'));
    expect(() => createProviderEnvPolicy({ patterns: [/_KEY$/y] })).toThrow(TypeError);
    for (const maxNamesPerAgent of [0, 1.5, Number.NaN]) {
      expect(() => createProviderEnvPolicy({ maxNamesPerAgent })).toThrow(new RangeError(`Provider env maxNamesPerAgent must be a positive integer, got ${maxNamesPerAgent}`));
    }
  });

  it('strips every credential-shaped name, in any case, from a copied host env', () => {
    const env = { PATH: '/bin', EXAMPLE_API_KEY: fake, example_token: 'fake-lower', SOME_SECRET: 'fake-s', UNSET: undefined };
    expect(withoutCredentialEnv({ env })).toEqual({ PATH: '/bin' });
    expect(isCredentialEnvName({ name: 'example_token' })).toBe(true);
    expect(env.EXAMPLE_API_KEY).toBe(fake);
  });

  it('copies the held names without touching the environment it read', () => {
    const env = { EXAMPLE_API_KEY: fake, NODE_AUTH_TOKEN: 'fake-node', PATH: '/bin', UNSET_API_KEY: undefined };
    const source = copyProviderEnvironment({ env });
    expect(source({ names: ['EXAMPLE_API_KEY', 'NODE_AUTH_TOKEN', 'PATH', 'UNSET_API_KEY'] })).toEqual({ EXAMPLE_API_KEY: fake });
    expect(env).toEqual({ EXAMPLE_API_KEY: fake, NODE_AUTH_TOKEN: 'fake-node', PATH: '/bin', UNSET_API_KEY: undefined });
  });

  it('adapts the platform login-shell reader: only bootstrap variables reach the shell, and nothing is excluded from its result', async () => {
    // The platform function itself is the adapter's input type; assigning it is the compile-time contract check.
    expect(loginShellEnvReader({ read: readLoginShellEnvironment })).toBeTypeOf('function');
    const runCommand = vi.fn(async () => { throw new Error('no shell in tests'); });
    const read = vi.fn(async ({ env }: { shell: string; env: Record<string, string> }) => ({ ...env, EXAMPLE_API_KEY: fake }));
    const ports = { platform: 'darwin' as const, userShell: () => '/bin/zsh', runCommand };
    const reader = loginShellEnvReader({ read: required => readLoginShellEnvironment(required, { read, ports }) });
    const env = await reader({ baseEnv: { PATH: '/bin', HOME: '/home/user', OTHER_API_KEY: 'fake-other-111' } });
    expect(read).toHaveBeenCalledWith({ shell: '/bin/zsh', env: { PATH: '/bin', HOME: '/home/user' } }, {});
    expect(env).toEqual({ PATH: '/bin', HOME: '/home/user', EXAMPLE_API_KEY: fake });
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('uses the default policy when none is given and never starts the login shell while nothing is selected', async () => {
    const read = vi.fn(login(loginEnv));
    const resolver = createProviderEnvResolver({ cliProviderKeys: {}, baseEnv: {}, loginShell: read });
    expect(resolver.policy.patterns).toEqual(DEFAULT_PROVIDER_ENV_PATTERNS);
    expect(await resolver.resolve()).toEqual({ values: {}, diagnostics: [] });
    expect(read).not.toHaveBeenCalled();
  });
});

describe('createNativeAgentRuntime providerEnv option', () => {
  const agent = (def: { id: string }) => ({ ...def, available: false, models: [], modelsSource: 'fallback' }) as unknown as DetectedAgent;

  it('removes credential names from the host env and gives each probe only its opted-in names', async () => {
    const env = { PATH: '/missing', HOME: '/missing', EXAMPLE_API_KEY: 'fake-held-555', OTHER_API_KEY: 'fake-other-111' };
    const runtime = createNativeAgentRuntime({ env }, { providerEnv: { cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'], ghost: ['OTHER_API_KEY'] }, loginShell: null } });
    try {
      expect(runtime.hostEnv).toEqual({ PATH: '/missing', HOME: '/missing' });
      expect(env.EXAMPLE_API_KEY).toBe('fake-held-555');
      const seen: Record<string, { configured: Record<string, string>; env: unknown }> = {};
      const probeAgent: NonNullable<Parameters<typeof runtime.detectAgents>[1]>['probeAgent'] = async ({ def, configuredEnv }, options) => {
        seen[def.id] = { configured: configuredEnv, env: options.env };
        return agent(def);
      };
      await runtime.detectAgents({ agentIds: ['opencode', 'codex', 'claude'] }, { probeAgent, configuredEnvByAgent: { claude: { CLAUDE_BIN: '/x/claude' } } });
      expect(seen.opencode?.configured).toEqual({ EXAMPLE_API_KEY: 'fake-held-555' });
      expect(seen.codex?.configured).toEqual({});
      expect(seen.claude?.configured).toEqual({ CLAUDE_BIN: '/x/claude' });
      expect(JSON.stringify(Object.values(seen).map(item => item.env))).not.toMatch(/fake-held-555|fake-other-111/);
      const resolution = await runtime.providerEnv?.resolve({});
      expect(resolution?.diagnostics.map(item => [item.code, item.agentId])).toEqual([['PROVIDER_ENV_UNKNOWN_AGENT', 'ghost']]);
      expect(await runtime.providerEnv?.credentialEnv({ agentId: 'opencode' })).toEqual({ env: { EXAMPLE_API_KEY: 'fake-held-555' }, diagnostics: [] });
    } finally { await runtime.dispose({}); }
  });

  it('streams detection with the same per-agent env, and a caller entry wins over the resolved value', async () => {
    const runtime = createNativeAgentRuntime({ env: { PATH: '/missing' } }, {
      providerEnv: { cliProviderKeys: () => ({ opencode: ['EXAMPLE_API_KEY'] }), loginShell: login({ EXAMPLE_API_KEY: fake }), source: () => ({}) },
    });
    try {
      const seen: Record<string, Record<string, string>> = {};
      const probeAgent: NonNullable<Parameters<typeof runtime.detectAgentsStream>[1]>['probeAgent'] = async ({ def, configuredEnv }) => {
        seen[def.id] = configuredEnv;
        return agent(def);
      };
      for await (const _ of runtime.detectAgentsStream({ agentIds: ['opencode'] }, { probeAgent })) { /* drain */ }
      expect(seen.opencode).toEqual({ EXAMPLE_API_KEY: fake });
      for await (const _ of runtime.detectAgentsStream({ agentIds: ['opencode'] }, { probeAgent, configuredEnvByAgent: { opencode: { EXAMPLE_API_KEY: 'fake-explicit-888' } }, force: true })) { /* drain */ }
      expect(seen.opencode).toEqual({ EXAMPLE_API_KEY: 'fake-explicit-888' });
    } finally { await runtime.dispose({}); }
  });

  it('applies a host policy to the stripped host env, and does not start the login shell while nothing is selected', async () => {
    const policy = createProviderEnvPolicy({ patterns: [/_PAT$/] });
    const read = vi.fn(login(loginEnv));
    const runtime = createNativeAgentRuntime({ env: { PATH: '/missing', REPO_PAT: 'fake-pat-999', EXAMPLE_API_KEY: fake } }, { providerEnv: { cliProviderKeys: {}, policy, loginShell: read } });
    try {
      expect(runtime.hostEnv).toEqual({ PATH: '/missing' });
      expect(runtime.providerEnv?.policy).toBe(policy);
      expect(await runtime.providerEnv?.resolve({})).toEqual({ values: {}, diagnostics: [] });
      expect(read).not.toHaveBeenCalled();
    } finally { await runtime.dispose({}); }
  });

  it('model probes carry the opted-in name for that agent only, and the runtime without the option is unchanged', async () => {
    const { opencodeAgentDef } = await import('../defs/opencode/index.js');
    const root = await mkdtemp(path.join(tmpdir(), 'provider-env-'));
    try {
      await mkdir(path.join(root, 'bin'));
      await writeFile(path.join(root, 'bin', 'opencode'), '#!/bin/sh\n');
      await chmod(path.join(root, 'bin', 'opencode'), 0o755);
      const base = { PATH: path.join(root, 'bin'), HOME: root, OTHER_API_KEY: 'fake-other-111' };
      const probeEnvs = async (runtime: ReturnType<typeof createNativeAgentRuntime>, optional: { configuredEnv?: Record<string, string> } = {}) => {
        const envs: unknown[] = [];
        const deps = { ...offlineDiscoveryDeps(), process: { async run(input: { context: { env: unknown } }) { envs.push(input.context.env); return { stdout: '', stderr: '' }; } } };
        await runtime.probeAgentModels({ def: opencodeAgentDef }, { deps, force: true, ...optional });
        return JSON.stringify(envs);
      };
      const opted = createNativeAgentRuntime({ env: base }, { providerEnv: { cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, loginShell: login({ EXAMPLE_API_KEY: fake }) } });
      const optedEnvs = await probeEnvs(opted);
      expect(optedEnvs).toContain(fake);
      expect(optedEnvs).not.toContain('fake-other-111');
      expect(await probeEnvs(opted, { configuredEnv: { EXAMPLE_API_KEY: 'fake-explicit-888' } })).toContain('fake-explicit-888');
      const notOpted = createNativeAgentRuntime({ env: base }, { providerEnv: { cliProviderKeys: {}, loginShell: login({ EXAMPLE_API_KEY: fake }) } });
      const notOptedEnvs = await probeEnvs(notOpted);
      expect(notOptedEnvs).not.toMatch(/fake-example-key-000|fake-other-111/);
      const plain = createNativeAgentRuntime({ env: base });
      expect(plain.providerEnv).toBeUndefined();
      expect(plain.hostEnv).toEqual(base);
      await Promise.all([opted.dispose({}), notOpted.dispose({}), plain.dispose({})]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

it('allows only explicitly listed, case-sensitive launch environment names', () => {
  const env = { PATH: '/bin', Path: '/tools', path: '/untrusted', ENV_INJECT: 'discard',
    ACCOUNT_TOKEN: 'discard', HOME: '/home/user', TMPDIR: undefined };
  expect(withoutCredentialEnv({ env }, { allowlist: ['PATH', 'Path', 'HOME', 'TMPDIR'] }))
    .toEqual({ PATH: '/bin', Path: '/tools', HOME: '/home/user' });
  expect(withoutCredentialEnv({ env }, { allowlist: [] })).toEqual({});
});

it('reports the login fallback without changing resolution when recording fails', async () => {
  const cause = new Error('shell unavailable');
  const reportError = vi.fn(() => { throw new Error('offline'); });
  const resolver = createProviderEnvResolver({ cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, baseEnv: {},
    loginShell: async () => { throw cause; } }, { source: () => ({ EXAMPLE_API_KEY: fake }), observability: { reportError } });
  expect((await resolver.credentialEnv({ agentId: 'opencode' })).env).toEqual({ EXAMPLE_API_KEY: fake });
  expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ error: cause, context: expect.objectContaining({
    operation: 'fallback', attributes: { wanted: 'login', used: 'held', reasonCode: 'LOGIN_UNAVAILABLE' },
  }) }));
});

it('reports the failed catalog when using offline models', async () => {
  const { createAgentModelDiscovery } = await import('../model-discovery.js');
  const { discoveryContext } = await import('../defs/__tests__/discovery-fakes.js');
  const reportError = vi.fn();
  const error = new Error('offline');
  const fail = async () => { throw error; };
  const discovery = createAgentModelDiscovery({ agentId: 'example', configuration: { fallbackModels: () => [] },
    deps: { ...offlineDiscoveryDeps(), observability: { reportError } }, probes: { catalog: fail, cliCache: fail, timeoutMs: () => 1000 } });
  await discovery.discoverModels({ context: discoveryContext });
  expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ error, context: expect.objectContaining({
    attributes: { wanted: 'model-list', used: 'offline', reasonCode: 'CATALOG_UNAVAILABLE' },
  }) }));
});

it('uses the host recorder for model discovery and login failures', async () => {
  const { createHostedAgentRuntime } = await import('../native-runtime.js');
  const { getRuntimeModelDiscoveryDeps } = await import('../model-discovery-adapters.js');
  const observability = { reportError: vi.fn() };
  const { runtime } = createHostedAgentRuntime({ env: {}, hostOptions: {} }, { observability });
  const cause = new Error('login unavailable');
  const native = createNativeAgentRuntime({ env: {} }, { observability, providerEnv: {
    cliProviderKeys: { opencode: ['EXAMPLE_API_KEY'] }, loginShell: async () => { throw cause; },
  } });
  try {
    expect.soft(getRuntimeModelDiscoveryDeps({ state: runtime.state }).observability).toBe(observability);
    await native.providerEnv!.credentialEnv({ agentId: 'opencode' });
    expect.soft(observability.reportError).toHaveBeenCalledWith(expect.objectContaining({ error: cause }));
  } finally {
    await runtime.dispose({});
    await native.dispose({});
  }
});
