import { describe, expect, it } from 'vitest';
import { createChatSettingsSnapshot, createChatSettingsGetRegistration, createPersonalCliToolsRegistrations } from '../../chat-settings.js';

const permissions = { enabled: true, capabilities: { shell: true, fileWrite: true, userMcp: false, subagents: true, userSettings: true, web: true, workflows: true, loginEnvironment: true } };
const input = { agentId: 'claude', model: 'sonnet', effort: 'high', permissions, plan: { verdict: 'RUN' as const, loadsOwn: false }, isolation: 'perRun' as const,
  toolIds: ['site_read', 'plugin_action'], servers: [{ id: 'external', transport: 'http', url: 'https://user:SENTINEL_PASSWORD@tools.example.test/private/SENTINEL_PATH?token=SENTINEL_TOKEN' }, { id: 'local', transport: 'stdio', args: ['SENTINEL_ARGS'], env: { key: 'SENTINEL_ENV' } }] };

describe('run-bound chat settings', () => {
  it('projects the actual launch snapshot and hostname only, excluding foreign secrets', () => {
    const snapshot = createChatSettingsSnapshot(input, {});
    expect(snapshot.capabilities.userMcp).toBe(false);
    expect(snapshot.source).toBe('provided');
    expect(snapshot.servers).toEqual([{ id: 'external', host: 'tools.example.test' }, { id: 'local', host: 'local command' }]);
    expect(snapshot.toolIds).toEqual(['site_read', 'plugin_action']);
    expect(snapshot.truncated).toBe(false);
    expect(JSON.stringify(snapshot)).not.toContain('SENTINEL');
    permissions.capabilities.shell = false;
    expect(snapshot.capabilities.shell).toBe(true);
    permissions.capabilities.shell = true;
  });
  it('reads pre-redacted source metadata and handles unknown addresses without exposing raw values', () => {
    const snapshot = createChatSettingsSnapshot({ ...input, servers: [{ id: 'known', transport: 'metadata', host: 'tools.example.test' }, { id: 'local', transport: 'metadata', host: 'local command' }, { id: 'malformed', transport: 'http', url: 'SENTINEL_NOT_URL' }] }, {});
    expect(snapshot.servers).toEqual([{ id: 'known', host: 'tools.example.test' }, { id: 'local', host: 'local command' }, { id: 'malformed', host: 'unknown' }]);
    expect(JSON.stringify(snapshot)).not.toContain('SENTINEL');
  });
  it('reports the chat\'s Always on value and source only when the host has live chats', () => {
    expect('alwaysOn' in createChatSettingsSnapshot(input, {})).toBe(false);
    expect(createChatSettingsSnapshot({ ...input, alwaysOn: { value: false, source: 'host_locked' } }, {}).alwaysOn)
      .toEqual({ value: false, source: 'host_locked' });
    const snapshot = createChatSettingsSnapshot({ ...input, alwaysOn: { value: true, source: 'default' },
      toolIds: Array.from({ length: 1000 }, (_, i) => `tool_${i}_${'x'.repeat(100)}`) }, {});
    expect(snapshot.alwaysOn).toEqual({ value: true, source: 'default' });
    expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThanOrEqual(2048);
  });
  it('bounds UTF-8 output to 2 KiB and explicitly marks a truncated inventory', () => {
    const snapshot = createChatSettingsSnapshot({ ...input, toolIds: Array.from({ length: 1000 }, (_, i) => `tool_${i}_${'x'.repeat(100)}`), servers: Array.from({ length: 100 }, (_, i) => ({ id: `server-${i}`, transport: 'http', url: 'https://tools.example.test/secret' })) }, {});
    expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThanOrEqual(2048);
    expect(snapshot.truncated).toBe(true);
  });
  it('keeps escaped scalar values within the hard byte cap without inventory', () => {
    const escaped = '\u0001'.repeat(1000);
    const keys = ['enabled', ...Object.keys(permissions.capabilities)];
    for (const source of ['site', 'byAgent', 'default', 'host_locked'] as const) {
      for (const isolation of ['none', 'no-client', 'perRun'] as const) {
        for (const loadsOwn of [false, true]) {
          for (const verdict of ['RUN', 'ASK', 'SETUP'] as const) {
            const snapshot = createChatSettingsSnapshot({ ...input, agentId: escaped, model: escaped, effort: escaped,
              permissions: { enabled: false, capabilities: {} }, toolIds: [], servers: [], isolation,
              sourceByKey: Object.fromEntries(keys.map(key => [key, source])),
              plan: { verdict, loadsOwn, reason: 'isolation_blocked', keys } }, {});
            expect(Buffer.byteLength(JSON.stringify(snapshot)), `${source}/${isolation}/${loadsOwn}/${verdict}`).toBeLessThanOrEqual(2048);
          }
        }
      }
    }
  });
  it('records an absent model, effort and inventory as null and empty, not as truncation', () => {
    const { model: _model, effort: _effort, toolIds: _toolIds, servers: _servers, ...bare } = input;
    const snapshot = createChatSettingsSnapshot(bare, {});
    expect([snapshot.model, snapshot.effort, snapshot.toolIds, snapshot.servers, snapshot.truncated]).toEqual([null, null, [], [], false]);
  });
  it('names a remote server with neither host nor URL as an unknown address', () => {
    const { toolIds: _toolIds, ...noTools } = input;
    const snapshot = createChatSettingsSnapshot({ ...noTools, servers: [{ id: 'bare', transport: 'http' }] }, {});
    expect(snapshot.toolIds).toEqual([]);
    expect(snapshot.servers).toEqual([{ id: 'bare', host: 'unknown' }]);
  });
  it('labels truncation of any launch scalar explicitly', () => {
    for (const fields of [{ agentId: 'x'.repeat(1000) }, { model: 'x'.repeat(1000) }, { effort: 'x'.repeat(1000) }]) {
      expect(createChatSettingsSnapshot({ ...input, ...fields }, {}).truncated).toBe(true);
    }
  });
  it('projects host-locked and per-agent origins without accepting arbitrary plan details', () => {
    const snapshot = createChatSettingsSnapshot({ ...input, sourceByKey: { enabled: 'host_locked', userMcp: 'byAgent' }, plan: { verdict: 'SETUP', reason: 'host_locked', keys: ['userMcp'] } }, {});
    expect(snapshot.sources.enabled).toBe('host_locked');
    expect(snapshot.sources.userMcp).toBe('byAgent');
    expect(snapshot.keys).toEqual(['userMcp']);
    expect(snapshot.reason).toBe('host_locked');
  });
  it('binds the argument-free tool to the authenticated execution context', async () => {
    const seen: unknown[] = [];
    const snapshot = createChatSettingsSnapshot(input, {});
    const tool = createChatSettingsGetRegistration({ readSnapshot: query => { seen.push(query); return query.runId === 'own' && query.principalId === 'owner' ? snapshot : undefined; } }, {});
    const ctx = { executionId: 'call', principal: { id: 'owner' }, run: { id: 'own' }, input: {}, signal: new AbortController().signal } as Parameters<typeof tool.handler>[0];
    expect(await tool.handler(ctx)).toEqual(snapshot);
    expect(seen).toEqual([{ runId: 'own', principalId: 'owner' }]);
    expect(await tool.handler({ ...ctx, input: undefined })).toEqual(snapshot);
    for (const input of [{ runId: 'foreign' }, { site: 'other' }, { principalId: 'other' }, null, []]) {
      await expect(tool.handler({ ...ctx, input })).rejects.toThrow('takes no arguments');
    }
    await expect(tool.handler({ ...ctx, run: { id: 'foreign' } })).rejects.toThrow('unavailable for this run');
    expect(tool.descriptor.requiresConfirmation).toBe(false);
    expect(tool.descriptor.readOnly).toBe(true);
  });
});

it('authorizes the read only if the actor has a live snapshot for that run', async () => {
  const snapshot = createChatSettingsSnapshot(input);
  const queries: unknown[] = [];
  const tool = createChatSettingsGetRegistration({ readSnapshot: (query) => {
    queries.push(query);
    return query.runId === 'run-a' && query.principalId === 'ana' ? snapshot : undefined;
  } });
  const authorize = tool.policy?.authorize;
  if (!authorize) throw new Error('chat settings must register an authorization policy');
  const ask = (runId: string, principalId: string) => authorize({
    run: { id: runId }, principal: { id: principalId }, input: {}, tool: tool.descriptor,
  });
  expect(await ask('run-a', 'ana')).toBe('allow');
  expect(await ask('run-a', 'bea')).toBe('deny');
  expect(await ask('run-b', 'ana')).toBe('deny');
  expect(queries).toEqual([
    { runId: 'run-a', principalId: 'ana' }, { runId: 'run-a', principalId: 'bea' }, { runId: 'run-b', principalId: 'ana' },
  ]);
});

it('reads and changes the app-wide personal CLI preference as ordinary catalog tools', async () => {
  let enabled = true;
  const [read, write] = createPersonalCliToolsRegistrations({
    get: () => ({ enabled }),
    set: async input => { enabled = input.enabled; return { enabled }; },
  });
  const ctx = { executionId: 'call', principal: { id: 'owner' }, run: { id: 'own' }, input: {},
    signal: new AbortController().signal } as Parameters<NonNullable<typeof read>['handler']>[0];
  expect(read!.descriptor.id).toBe('get_personal_cli_tools');
  expect(write!.descriptor).toMatchObject({ id: 'set_personal_cli_tools', requiresConfirmation: false,
    keywords: expect.stringContaining('my MCP') });
  expect(await read!.handler(ctx)).toEqual({ enabled: true });
  await expect(write!.handler({ ...ctx, input: { enabled: 'false' } })).rejects.toThrow('PERSONAL_CLI_TOOLS_INVALID_INPUT');
  expect(await write!.handler({ ...ctx, input: { enabled: false } })).toEqual({ enabled: false });
  expect(await read!.handler(ctx)).toEqual({ enabled: false });
});
