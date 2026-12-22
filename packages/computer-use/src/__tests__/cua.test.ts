/** Cua Driver parsing against a scripted child process; no binary is spawned. */
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { driverEnv } from '../cua/env.js';
import { createCuaDriver } from '../cua/provider.js';
import { parseCuaSnapshot } from '../cua/snapshot.js';

type Request = { id?: number; method: string; params?: { name?: string; arguments?: Record<string, unknown>; clientInfo?: { name: string } } };
type Script = (request: Request) => unknown;

const spawned = vi.hoisted(() => ({ next: undefined as unknown }));
vi.mock('node:child_process', () => ({ spawn: () => spawned.next }));

const tools = ['list_apps', 'list_windows', 'get_window_state', 'click', 'type_text', 'check_permissions'];
const window = { pid: 7, window_id: 3, is_on_screen: true, layer: 0, title: 'Field notes' };
const answers: Record<string, unknown> = {
  list_apps: { apps: [
    { running: true, pid: 7, name: 'Notes Editor', bundle_id: 'invalid.example.editor' },
    { running: true, pid: 8, name: 'Host', bundle_id: 'invalid.example.host' },
    { running: false, pid: 9, name: 'Closed', bundle_id: 'invalid.example.closed' },
    { running: true, pid: 10, name: 'Nameless' },
  ] },
  list_windows: { windows: [window, { ...window, window_id: 4, minimized: true }, { ...window, window_id: 5, layer: 2 }] },
  check_permissions: { accessibility: true, screen_recording: true },
};

function fakeChild(script: Script) {
  const requests: Request[] = [];
  const stdout = new PassThrough();
  const stdin = new Writable({ write(chunk, _encoding, done) {
    const request = JSON.parse(String(chunk)) as Request;
    requests.push(request);
    const reply = request.id === undefined ? undefined : script(request);
    if (reply !== undefined) stdout.write((typeof reply === 'string' ? reply : JSON.stringify({ jsonrpc: '2.0', id: request.id, result: reply })) + '\n');
    done();
  } });
  spawned.next = Object.assign(new EventEmitter(), { stdin, stdout, kill: vi.fn() });
  return requests;
}

const standard: Script = ({ method, params }) => {
  if (method === 'initialize') return { serverInfo: { name: 'cua-driver' }, capabilities: { tools: {} } };
  if (method === 'tools/list') return { tools: tools.map((name) => ({ name })) };
  return { structuredContent: answers[params!.name!] ?? {} };
};
const signal = () => new AbortController().signal;
const open = (options = {}) => createCuaDriver({ env: {}, excludedPid: 8, ...options });

beforeEach(() => { spawned.next = undefined; });

describe('Cua Driver client', () => {
  it('introduces itself with the host client name and lists only grantable apps', async () => {
    const requests = fakeChild(standard);
    const apps = await open({ clientName: 'host-computer-use' }).listApps(signal());
    expect(apps).toMatchObject([{ name: 'Notes Editor', identity: 'invalid.example.editor' }]);
    expect(requests[0]!.params!.clientInfo!.name).toBe('host-computer-use');
  });

  it('lists only ordinary on-screen windows of the requested app', async () => {
    fakeChild(standard);
    const driver = open();
    const [app] = await driver.listApps(signal());
    await expect(driver.listWindows(app!.id, signal())).resolves.toEqual([{ id: '3', title: 'Field notes' }]);
    await expect(driver.listWindows('unknown', signal())).rejects.toThrow('The granted desktop app is unavailable.');
  });

  it('binds an action to the window and its element token, in the background', async () => {
    const requests = fakeChild(standard);
    const driver = open();
    const [app] = await driver.listApps(signal());
    await driver.act({ app: app!.id, window: '3' }, { kind: 'type', target: { kind: 'element', id: 't1' }, text: 'hi' }, signal());
    expect(requests.at(-1)!.params).toMatchObject({ name: 'type_text',
      arguments: { pid: 7, window_id: 3, delivery_mode: 'background', element_token: 't1', text: 'hi' } });
  });

  it('refuses a point for an element action and sends nothing', async () => {
    const requests = fakeChild(standard);
    const driver = open();
    await expect(driver.act({ app: 'a', window: '3' }, { kind: 'click', target: { kind: 'point', x: 1, y: 1, frame: 'f' } }, signal()))
      .rejects.toThrow('needs an accessibility element');
    expect(requests).toEqual([]);
  });

  it('rejects a server that is not Cua Driver', async () => {
    fakeChild(() => ({ serverInfo: { name: 'other' }, capabilities: { tools: {} } }));
    await expect(open().listApps(signal())).rejects.toThrow('unsupported MCP interface');
  });

  it.each([
    ['an error result', { isError: true }],
    ['a refused execution', { structuredContent: { execution_state: 'refused' } }],
    ['an unverifiable effect', { structuredContent: { effect: 'unverifiable' } }],
  ])('does not trust %s', async (_name, result) => {
    fakeChild((request) => (request.method === 'tools/call' ? result : standard(request)));
    await expect(open().listApps(signal())).rejects.toThrow('could not verify this request');
  });

  it('reports a driver that lacks a required tool', async () => {
    fakeChild((request) => (request.method === 'tools/list' ? { tools: [] } : standard(request)));
    await expect(open().listApps(signal())).rejects.toThrow('missing a required tool');
  });

  it('disconnects on output that is not JSON', async () => {
    fakeChild(() => 'not json');
    await expect(open().listApps(signal())).rejects.toThrow('Cua Driver disconnected.');
  });
});

describe('Cua snapshot parsing', () => {
  const data = {
    snapshot_id: 's', window_title: 'Field notes', truncated: false, nodes_pending: 0,
    elements: [
      { element_index: 0, element_token: 'root', role: 'AXWindow', title: 'Field notes' },
      { element_index: 1, parent_index: 0, element_token: 'draft', role: 'AXTextField', label: 'Draft', value: 'text', enabled: true },
      { element_index: 2, element_token: 'pw', role: 'AXTextField', subrole: 'AXSecureTextField', value: 'secret', enabled: true },
    ],
  };

  it('never carries the value of a secure field and never lets it take text', () => {
    const [, draft, secure] = parseCuaSnapshot(data, true).elements;
    expect(draft).toMatchObject({ id: 'draft', parent: 'root', value: 'text', textEntry: true, protected: false });
    expect(secure).toMatchObject({ protected: true, textEntry: false });
    expect(secure).not.toHaveProperty('value');
  });

  it.each([
    ['truncated', { truncated: true }],
    ['still walking', { nodes_pending: 3 }],
    ['degraded', { degraded_reason: 'timeout' }],
    ['unidentified', { snapshot_id: undefined }],
  ])('is incomplete when the tree is %s', (_name, change) => {
    expect(parseCuaSnapshot(data, true).complete).toBe(true);
    expect(parseCuaSnapshot({ ...data, ...change }, true).complete).toBe(false);
  });

  it('needs an explicit completeness flag off macOS', () => {
    expect(parseCuaSnapshot(data, false).complete).toBe(false);
    expect(parseCuaSnapshot({ ...data, elements_complete: true }, false).complete).toBe(true);
  });
});

describe('driver environment', () => {
  it('passes only the allowed variables, with the resolved PATH', () => {
    expect(driverEnv({ HOME: '/home/a', Path: '/bin', API_TOKEN: 'secret' }, '/opt/bin')).toEqual({ HOME: '/home/a', PATH: '/opt/bin' });
    expect(driverEnv({ Path: '/bin' })).toEqual({ PATH: '/bin' });
  });
});
