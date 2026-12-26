import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createNativeAgentRuntime, ExternalDriverDisabledError } from '../native-runtime.js';
import { getAgentDef } from '../registry.js';
import { driverCommand } from '../external-driver/client.js';
import { ticketName, type Ticket } from '../external-driver/ticket.js';
import { runTools } from '../external-driver/tools.js';

const id = 'external-driver';
const env = { JINI_EXTERNAL_DRIVER: '1' };
const enabled = { allowExternalDriver: true };
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'driver-test-'));
  const hostEnv = { ...env, JINI_DRIVER_DIR: dir };
  const runtime = createNativeAgentRuntime({ env: hostEnv }, enabled);
  cleanups.push(() => rm(dir, { recursive: true, force: true }), () => runtime.dispose({}));
  const command = (...args: string[]) => driverCommand(args, hostEnv);
  return { dir, runtime, command };
}

it('requires both host switches, never registers globally and discovers without a binary', async () => {
  for (const host of [createNativeAgentRuntime({ env }), createNativeAgentRuntime({ env: {} }, enabled),
    createNativeAgentRuntime({ env: { JINI_EXTERNAL_DRIVER: 'true' } }, enabled)]) {
    expect(host.getAgentDef({ id })).toBeNull();
    expect(host.externalDriver).toBeUndefined();
    expect(await host.detectAgents({ agentIds: [id] })).toEqual([]);
    await host.dispose({});
  }
  const { runtime } = await fixture();
  expect(getAgentDef({ id })).toBeNull();
  const def = runtime.getAgentDef({ id })!;
  expect(def.id).toBe(id);
  expect(runtime.resolveAgentLaunch({ def }).launchPath).toBeNull();
  const agents = await runtime.detectAgents({ agentIds: [id] });
  expect(agents).toMatchObject([{ id, available: true, authStatus: 'ok' }]);
  const streamed = [];
  for await (const agent of runtime.detectAgentsStream({ agentIds: [id] })) streamed.push(agent);
  expect(streamed).toEqual(agents);
  expect(await runtime.detectAgents({ agentIds: [] })).toEqual([]);
});

it('refuses production and packaged hosts with a typed code even with both opt-ins', () => {
  for (const create of [
    () => createNativeAgentRuntime({ env: { ...env, NODE_ENV: 'production' } }, enabled),
    () => createNativeAgentRuntime({ env }, { ...enabled, isPackaged: true }),
    () => createNativeAgentRuntime({ env: { ...env, JINI_PACKAGED: '1' } }, enabled),
  ]) {
    expect(create).toThrow(ExternalDriverDisabledError);
    expect(create).toThrow(expect.objectContaining({ code: 'EXTERNAL_DRIVER_DISABLED' }));
  }
});

function turn(runId: string) {
  return { runId, signal: new AbortController().signal, prompt: 'Hello', onText: vi.fn(async (_text: string) => {}) };
}

it('pins the callback to loopback before minting any credential', async () => {
  const credential = vi.fn(() => 'secret');
  await expect(runTools({ ...turn('remote'), bridge: { daemonUrl: 'https://example.com', credential } }))
    .rejects.toThrow('loopback');
  expect(credential).not.toHaveBeenCalled();
});

it('accepts the other spellings of the search and describe arguments', async () => {
  const fetcher = vi.fn(async (_url: string | URL | globalThis.Request) => Response.json({ ok: true }));
  const { call } = await runTools({ ...turn('spellings'), bridge: { daemonUrl: 'http://127.0.0.1:4321' } }, fetcher);
  for (const name of ['id', 'toolId', 'tool_id', 'name']) await call({ name: 'describe_tool', input: { [name]: 'posts.read' } });
  await call({ name: 'search_tools', input: { query: 'posts', max_results: 3 } });
  await call({ name: 'search_tools', input: { query: 'posts', limit: '8' } });
  const origin = 'http://127.0.0.1:4321/api/tools/';
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    ...Array(4).fill(origin + 'posts.read'), origin + 'search?q=posts&limit=3', origin + 'search?q=posts&limit=8',
  ]);
  expect(await call({ name: 'describe_tool', input: { id: 'posts.read', name: 'posts.write' } })).toEqual({
    isError: true, code: 'INVALID_TOOL_INPUT', error: 'Expected one value for id',
  });
  expect(await call({ name: 'search_tools', input: {} })).toEqual({
    isError: true, code: 'INVALID_TOOL_INPUT', error: 'Expected search query',
  });
  expect(await call({ name: 'search_tools', input: { query: 'posts', limit: 3, max_results: 8 } })).toEqual({
    isError: true, code: 'INVALID_TOOL_INPUT', error: 'Expected one value for limit',
  });
  expect(fetcher).toHaveBeenCalledTimes(6);
});

it('keeps bridge request exceptions out of the returned tool error', async () => {
  const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('Private upstream diagnostic'));
  const { call } = await runTools({ ...turn('unavailable'), bridge: { daemonUrl: 'http://127.0.0.1:4321' } }, fetcher);
  expect(await call({ name: 'search_tools', input: { query: 'posts' } })).toEqual({
    isError: true, error: 'No confirmed result. Verify state before retrying.',
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('reports an unencodable tool id before any request', async () => {
  const fetcher = vi.fn<typeof fetch>();
  const { call } = await runTools({ ...turn('invalid-id'), bridge: { daemonUrl: 'http://127.0.0.1:4321' } }, fetcher);
  expect(await call({ name: 'describe_tool', input: { id: '\ud800' } })).toEqual({
    isError: true, code: 'INVALID_TOOL_INPUT', error: 'Invalid tool id',
  });
  expect(fetcher).not.toHaveBeenCalled();
});

it('round trips the four shell commands, rejects replays and retires the private ticket', async () => {
  const { dir, runtime, command } = await fixture();
  const input = turn('chat');
  const done = runtime.externalDriver!.run(input);
  const first = await command('next');
  expect(first).toMatchObject({ ok: true, value: { runId: 'chat', messages: [{ role: 'user', content: 'Hello' }], tools: [] } });
  const { step } = first.value as { step: string };
  const path = join(dir, ticketName('chat'));
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect(await command('tool', step, 'missing', '{}', 'Checking')).toEqual({ ok: true, value: { step, accepted: true } });
  expect(await command('tool', step, 'missing', '{}')).toEqual({ ok: false, value: { error: 'stale_step' } });
  const next = await command('result', step);
  expect(next.value).toMatchObject({ results: [{ name: 'missing', content: { isError: true, error: 'No tools configured' } }] });
  const final = (next.value as { step: string }).step;
  expect(final).not.toBe(step);
  expect(await command('reply', final, 'No tools.')).toEqual({ ok: true, value: { step: final, accepted: true } });
  expect(await done).toBe('completed');
  expect(input.onText.mock.calls).toEqual([['Checking'], ['No tools.']]);
  expect(await readdir(dir)).toEqual([]);
});

it('isolates overlapping runs and rejects foreign tokens and malformed replies without advancing', async () => {
  const { dir, runtime } = await fixture();
  const read = async (runId: string) => {
    const item = turn(runId);
    const done = runtime.externalDriver!.run(item);
    const view = await driverCommand(['next'], { JINI_DRIVER_DIR: dir, JINI_DRIVER_RUN_ID: runId });
    const ticket: Ticket = JSON.parse(await readFile(join(dir, ticketName(runId)), 'utf8'));
    expect(JSON.stringify(view)).not.toContain(ticket.token);
    return { ticket, done, item, step: (view.value as { step: string }).step };
  };
  const a = await read('first');
  const b = await read('second');
  expect(a.ticket.token).not.toBe(b.ticket.token);
  const url = 'http://127.0.0.1:' + a.ticket.port + '/reply';
  const send = async (token: string, body: unknown) => (await fetch(url, {
    method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify(body),
  })).status;
  expect(await send(b.ticket.token, { step: a.step, text: 'forged' })).toBe(403);
  expect(await send(a.ticket.token, { step: a.step, calls: [{ name: 'x', input: [] }] })).toBe(400);
  expect(await send(a.ticket.token, { step: a.step, text: 'real' })).toBe(202);
  expect(await a.done).toBe('completed');
  await runtime.dispose({});
  expect(await b.done).toBe('cancelled');
  expect(a.item.onText.mock.calls).toEqual([['real']]);
  expect(b.item.onText).not.toHaveBeenCalled();
  expect(await readdir(dir)).toEqual([]);
});

it('bounds a turn even when the host credential resolver never settles', async () => {
  const { dir } = await fixture();
  const runtime = createNativeAgentRuntime({ env: { ...env, JINI_DRIVER_DIR: dir } }, { ...enabled, externalDriverTimeoutMs: 250 });
  cleanups.push(() => runtime.dispose({}));
  const credential = vi.fn(() => new Promise<string>(() => {}));
  const outcome = await runtime.externalDriver!.run({
    ...turn('blocked'), bridge: { daemonUrl: 'http://127.0.0.1:12345', credential },
  });
  expect(outcome).toBe('timeout');
  expect(credential).toHaveBeenCalledWith({ runId: 'blocked' });
  expect(await readdir(dir)).toEqual([]);
});
