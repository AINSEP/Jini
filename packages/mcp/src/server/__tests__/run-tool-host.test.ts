import { expect, it, vi } from 'vitest';
import { assembleRunToolHost } from '../run-tool-host.js';
import { serve } from '../../bin/serve.js';

it('does not advertise unavailable callback tools or the active context resource', async () => {
  const fetchImpl = vi.fn<typeof fetch>();
  const { required, options } = await assembleRunToolHost({ runId: 'run-1', resolveBaseUrl: () => 'http://daemon.invalid' }, { fetchImpl });
  expect(required.tools.map(tool => tool.name)).toEqual([
    'search_tools', 'describe_tool', 'execute_delegated_tool', 'execute_readonly_delegated_tool', 'wait_for',
  ]);
  expect(options.resources?.map(resource => resource.uri)).toEqual(['jini://site-guide']);
  expect(options.instructions).not.toContain('check_messages');
  expect(options.messageRelay).toBeUndefined();
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('advertises the opted-in active context without also enabling run management or agent listing', async () => {
  const { required, options } = await assembleRunToolHost({ runId: 'run-1', resolveBaseUrl: () => 'http://daemon.invalid' },
    { activeContext: true });
  expect(required.tools.map(tool => tool.name)).toEqual([
    'get_active_context', 'search_tools', 'describe_tool', 'execute_delegated_tool', 'execute_readonly_delegated_tool', 'wait_for',
  ]);
  expect(options.resources?.map(resource => resource.uri)).toContain('jini://active');
});

it('stdio and HTTP assemble the same run surface', async () => {
  const resolveBaseUrl = async () => 'http://daemon.invalid';
  const expected = await assembleRunToolHost({ runId: 'run-1', resolveBaseUrl }, { credential: 'callback', messageRelayNonce: 'a'.repeat(48),
    activeContext: true, runManagement: true, agentList: true });
  const create = vi.fn(() => ({ run: async () => {} }));
  await serve({}, { env: { JINI_RUN_ID: 'run-1', JINI_DAEMON_TOKEN: 'callback', JINI_MESSAGE_RELAY: '1', JINI_MESSAGE_RELAY_NONCE: 'a'.repeat(48),
    JINI_ACTIVE_CONTEXT: '1', JINI_RUN_MANAGEMENT: '1', JINI_AGENT_LIST: '1' },
    resolveDaemonUrl: resolveBaseUrl, createMcpToolServer: create });
  const [required, options] = create.mock.calls[0] as unknown as [typeof expected.required, typeof expected.options];
  expect(required.tools.map(tool => tool.name)).toEqual(expected.required.tools.map(tool => tool.name));
  expect(options.resources?.map(resource => resource.uri)).toEqual(expected.options.resources?.map(resource => resource.uri));
  expect(options.instructions).toBe(expected.options.instructions);
  expect(options.authHeaders).toEqual(expected.options.authHeaders);
  expect(options.delegatedTools).toEqual(expected.options.delegatedTools);
  expect(options.messageRelay).toEqual(expected.options.messageRelay);
  expect(options.resultPaging).toBe(expected.options.resultPaging);
});

it('assembly uses explicit inputs without process environment', async () => {
  const host = await assembleRunToolHost({ runId: 'explicit-run', resolveBaseUrl: () => 'http://explicit.invalid' }, { credential: 'explicit-token' });
  expect(await host.required.resolveBaseUrl()).toBe('http://explicit.invalid');
  expect(host.options.authHeaders).toEqual({ Authorization: 'Bearer explicit-token' });
  expect(host.options.delegatedTools?.runId).toBe('explicit-run');
  expect(host.options.resultPaging).toBe(true);
  expect(host.options.delegatedTools?.initialTools).toEqual([]);
  expect(host.required.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['execute_delegated_tool', 'execute_readonly_delegated_tool', 'describe_tool', 'wait_for']));
  expect(host.options.instructions).toContain('read_tool_result');
  expect(host.options.instructions).toContain('When steps are known up front, send them as one batch; break out only to look at a result before branching.');
});

it('absent explicit credentials and metadata never inherit another process run', async () => {
  vi.stubEnv('JINI_DAEMON_TOKEN', 'foreign-callback');
  vi.stubEnv('JINI_STARTUP_TOOL_IDS', '["foreign.tool"]');
  vi.stubEnv('JINI_MESSAGE_RELAY', '1');
  vi.stubEnv('JINI_MESSAGE_RELAY_NONCE', 'a'.repeat(48));
  try {
    const fetchImpl = vi.fn<typeof fetch>();
    const host = await assembleRunToolHost({ runId: 'explicit-run', resolveBaseUrl: () => 'http://explicit.invalid' }, { fetchImpl });
    expect(host.options.authHeaders).toBeUndefined();
    expect(host.options.messageRelay).toBeUndefined();
    expect(host.options.delegatedTools?.initialTools).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); }
});

it('rejects an invalid relay nonce before resolving daemon startup tools', async () => {
  const resolveBaseUrl = vi.fn(() => 'http://daemon.invalid');
  const fetchImpl = vi.fn<typeof fetch>();
  await expect(assembleRunToolHost({ runId: 'run-1', resolveBaseUrl }, {
    messageRelayNonce: 'a'.repeat(47), startupToolIds: ['required.tool'], fetchImpl,
  })).rejects.toThrow(new Error('relay requires a 48-hex-character nonce'));
  expect(resolveBaseUrl).not.toHaveBeenCalled();
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('loads each requested startup descriptor once from the same authenticated daemon used by the host', async () => {
  const resolveBaseUrl = vi.fn().mockReturnValueOnce('http://daemon.invalid').mockReturnValue('http://wrong.invalid');
  const descriptors = [
    { id: 'catalog.read', description: 'Read the catalog', readOnly: true, inputSchema: { type: 'object' } },
    { id: 'catalog.edit', description: 'Edit the catalog', readOnly: false, inputSchema: { type: 'object' } },
  ];
  const requests: Array<{ url: string; method: string | undefined; auth: string | null }> = [];
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    requests.push({ url, method: init?.method, auth: new Headers(init?.headers).get('authorization') });
    const descriptor = descriptors.find(entry => url === `http://daemon.invalid/api/tools/${entry.id}`);
    if (!descriptor) throw new Error(`Unexpected descriptor target ${url}`);
    return Response.json(descriptor);
  });
  const host = await assembleRunToolHost({ runId: 'run-1', resolveBaseUrl }, {
    credential: 'fixture-callback', startupToolIds: ['catalog.read', 'catalog.edit', 'catalog.read'], fetchImpl,
  });
  expect(host.options.delegatedTools?.initialTools).toEqual(descriptors);
  expect(requests).toEqual([
    { url: 'http://daemon.invalid/api/tools/catalog.read', method: 'GET', auth: 'Bearer fixture-callback' },
    { url: 'http://daemon.invalid/api/tools/catalog.edit', method: 'GET', auth: 'Bearer fixture-callback' },
  ]);
  expect(await host.required.resolveBaseUrl()).toBe('http://daemon.invalid');
  expect(resolveBaseUrl).toHaveBeenCalledOnce();
});

it('startup discovery defaults to the host fetch when no fetch port is supplied', async () => {
  const descriptor = { id: 'catalog.status', description: 'Status', readOnly: true, inputSchema: { type: 'object' } };
  const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url) !== 'http://daemon.invalid/api/tools/catalog.status' || init?.method !== 'GET') {
      throw new Error('unexpected startup discovery request');
    }
    return Response.json(descriptor);
  });
  vi.stubGlobal('fetch', fetchImpl);
  try {
    const host = await assembleRunToolHost({ runId: 'run-default-fetch', resolveBaseUrl: () => 'http://daemon.invalid' },
      { startupToolIds: ['catalog.status'], credential: 'callback-default' });
    expect(host.options.delegatedTools?.initialTools).toEqual([descriptor]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('http://daemon.invalid/api/tools/catalog.status');
    expect(init?.method).toBe('GET');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer callback-default');
  } finally { vi.unstubAllGlobals(); }
});
