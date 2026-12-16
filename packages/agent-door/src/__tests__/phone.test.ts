import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import type { McpToolDef } from '@jini-ai/mcp';
import { mountAgentDoor, type DoorOptions } from '../mount.js';
import { createPhoneBackend, createPhoneSession, PhoneError, iphoneReason } from '../phone.js';
import { commands, type Run } from '../phone/exec.js';

const fixture = (name: string) => readFileSync(new URL('./fixtures/' + name, import.meta.url));
const first = 'B9DC4E01-0845-4CC3-8C9C-1CC72A9186AA';
const second = '631CA45A-13E2-4B92-B157-B8F757A888C3';
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const screenshot = { kind: 'screenshot' } as const;

function setup(android = false, override?: Run) {
  const run = vi.fn<Run>(async (binary, ...args) => {
    const command = [binary, ...args].join(' ');
    if (command === 'xcrun simctl list devices --json') return fixture('simctl.json');
    if (command === 'xcrun xcdevice list --timeout 2') return Buffer.from(JSON.stringify([
      { platform: 'com.apple.platform.iphoneos', identifier: 'physical', name: 'iPhone', available: true, simulator: false },
    ]));
    if (command === 'adb devices -l') return android ? fixture('adb.txt') : Buffer.alloc(0);
    if (override) return override(binary, ...args);
    if (command.includes('screenshot') || command.includes('screencap')) return png;
    return Buffer.alloc(0);
  });
  const shutdownSync = vi.fn();
  const backend = createPhoneBackend({}, { run, shutdownSync });
  const session = createPhoneSession(backend, 100);
  return { backend, run, session, shutdownSync };
}

afterEach(() => vi.useRealTimers());

it('prefers connected targets to a cold simulator and never shuts them down', async () => {
  vi.useFakeTimers();
  const { session, run } = setup(true);
  expect((await session.list()).slice(-2)).toMatchObject([
    { id: 'emulator-5554', kind: 'emulator' }, { name: 'Pixel 7', kind: 'device' },
  ]);
  await session.run(screenshot);
  await vi.advanceTimersByTimeAsync(600_000);
  await session.close();
  expect(run).toHaveBeenCalledWith('adb', '-s', 'emulator-5554', 'exec-out', 'screencap', '-p');
  expect(run.mock.calls.filter(c => ['boot', 'shutdown'].includes(c[2]!))).toEqual([]);
});

it('serializes racing requests, reuses a single boot and waits for idle after completion', async () => {
  vi.useFakeTimers();
  let resume!: (data: Buffer) => void;
  let signal!: () => void;
  const hold = new Promise<Buffer>(resolve => { resume = resolve; });
  const started = new Promise<void>(resolve => { signal = resolve; });
  const { session, run } = setup(false, async (_, ...args) => {
    if (args.includes('screenshot')) { signal(); return hold; }
    return Buffer.alloc(0);
  });
  const work = Promise.all([session.run(screenshot), session.run(screenshot, second)]);
  await started;
  await vi.advanceTimersByTimeAsync(500);
  expect(run.mock.calls.filter(c => c.includes('screenshot'))).toHaveLength(1);
  resume(png);
  await work;
  await vi.advanceTimersByTimeAsync(99);
  expect(run.mock.calls.filter(c => c.includes('shutdown'))).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await session.close();
  expect(run.mock.calls.filter(c => c[1] === 'simctl' && c[2] !== 'list')).toEqual([
    ['xcrun', 'simctl', 'boot', first],
    ['xcrun', 'simctl', 'bootstatus', first],
    ...Array(2).fill(['xcrun', 'simctl', 'io', first, 'screenshot', '--type=png', '-']),
    ['xcrun', 'simctl', 'shutdown', first],
  ]);
});

it('reports the physical iPhone limitation before issuing commands', async () => {
  const { session, run } = setup();
  expect(await session.list()).toContainEqual(expect.objectContaining({ id: 'physical', supported: false, reason: iphoneReason }));
  await expect(session.run(screenshot, 'physical')).rejects.toMatchObject({ code: 'unsupported', message: iphoneReason });
  expect(run.mock.calls.some(c => c.includes('physical'))).toBe(false);
});

it.each(['file:///test', 'javascript:alert(1)', 'intent://x', 'custom://x', 'http:bad', 'exp://'])(
  'rejects %s before selection', async url => {
    const { session, run } = setup();
    await expect(session.run({ kind: 'open_url', url })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(run).not.toHaveBeenCalled();
  });

it('quotes URL arguments for the Android remote shell', async () => {
  const { session, run } = setup(true);
  await session.run({ kind: 'open_url', url: 'https://example.org/?x=1&y=2' });
  expect(run.mock.calls.filter(c => c.includes('shell')).map(c => c.slice(4))).toEqual([
    ['am', 'start', '-a', 'android.intent.action.VIEW', '-d', "'https://example.org/?x=1&y=2'"],
  ]);
});

it.each([
  [first, 'i', 'exp'], [first, 'i', 'exps'],
  ['emulator-5554', 'a', 'exp'], ['emulator-5554', 'a', 'exps'],
])('requires Expo Go on %s and recommends pressing %s for %s links', async (id, key, scheme) => {
  const { session, run } = setup(true, async (_, ...args) => {
    if (args.includes('get_app_container')) throw new PhoneError('command_failed', 'No container');
    if (args.includes('packages')) return Buffer.from('package:host.exp.exponent.beta\n');
    return Buffer.alloc(0);
  });
  try {
    await expect(session.run({ kind: 'open_url', url: scheme + '://example.org' }, id))
      .rejects.toMatchObject({ code: 'expo_missing', message: expect.stringMatching(
        new RegExp('Expo Go is missing on ' + id + '.*npx expo start then press ' + key),
      ) });
    expect(run.mock.calls.some(c => c.includes('openurl') || c.includes('start'))).toBe(false);
  } finally { await session.close(); }
});

it('preserves a timeout checking the simulator container', async () => {
  const { session, run } = setup(false, async (_, ...args) => {
    if (args.includes('get_app_container')) throw new PhoneError('timeout', 'xcrun timed out.');
    return Buffer.alloc(0);
  });
  try {
    await expect(session.run({ kind: 'open_url', url: 'exp://localhost:8081' })).rejects.toMatchObject({ code: 'timeout' });
    expect(run.mock.calls.some(c => c.includes('openurl'))).toBe(false);
  } finally { await session.close(); }
});

it.each([[first, 'com.apple.springboard'], ['emulator-5554', 'com.android.settings']])(
  'uses Maestro for hierarchy, literal text, taps and swipes on %s', async (id, appId) => {
    const files: string[] = [];
    const flows: string[] = [];
    const { session, run } = setup(true, async (bin, ...args) => {
      if (bin === 'maestro') {
        if (args.includes('hierarchy')) return fixture('maestro.json');
        const file = args.at(-1)!;
        files.push(file);
        flows.push(readFileSync(file, 'utf8'));
      }
      return Buffer.alloc(0);
    });
    const text = "a b';&|$(id) %s\n- launchApp";
    try {
      expect(await session.run({ kind: 'read' }, id)).toEqual([
        { label: 'Home', role: '', bounds: { x: 0, y: 0, width: 390, height: 844 } },
        { label: 'Next', role: 'Button', bounds: { x: 30, y: 100, width: 90, height: 60 } },
      ]);
      await session.run({ kind: 'type', text }, id);
      await session.run({ kind: 'tap', target: 'Next' }, id);
      await session.run({ kind: 'tap', target: { x: 4, y: 7 } }, id);
      await session.run({ kind: 'swipe', from: { x: 2, y: 3 }, to: { x: 5, y: 6 }, durationMs: 400 }, id);
      await expect(session.run({ kind: 'tap', target: 'N.*' }, id)).rejects.toMatchObject({ code: 'label_missing' });
      expect(run.mock.calls.filter(c => c[0] === 'maestro')).toEqual([
        ['maestro', '--udid', id, 'hierarchy'],
        ['maestro', '--udid', id, 'test', '-e', 'DOOR_VALUE=' + text, files[0]],
        ['maestro', '--udid', id, 'hierarchy'],
        ...files.slice(1).map(file => ['maestro', '--udid', id, 'test', file]),
        ['maestro', '--udid', id, 'hierarchy'],
      ]);
      expect(flows).toEqual([
        { inputText: '${DOOR_VALUE}' },
        { tapOn: { point: '75,130' } },
        { tapOn: { point: '4,7' } },
        { swipe: { start: '2,3', end: '5,6', duration: 400 } },
      ].map(step => 'appId: ' + appId + '\n---\n' + JSON.stringify([step]) + '\n'));
      for (const file of files) expect(() => readFileSync(file)).toThrow(/ENOENT/);
    } finally { await session.close(); }
  });

it('returns actionable missing executable and timeout errors from real subprocesses', async () => {
  await expect(commands({ binaries: { adb: '/no-such-sdk/adb' } }).run('adb', 'devices'))
    .rejects.toMatchObject({ code: 'missing_binary', message: 'adb is missing. Install Android SDK Platform-Tools.' });
  await expect(commands({ binaries: { adb: process.execPath }, timeoutMs: 50 }).run('adb', '-e', 'setTimeout(()=>{},10000)'))
    .rejects.toMatchObject({ code: 'timeout' });
});

function host() {
  const { backend, run } = setup();
  const tools: McpToolDef[] = [];
  const options: DoorOptions = {
    dev: true, appId: 'test', env: {}, phone: { backend },
    async publishDoor() { return async () => {}; },
    async startMcpHttpToolServer(input) {
      tools.push(...input.tools);
      return { url: 'http://localhost', token: 'test', async close() {} };
    },
  };
  const call = (name: string, args = {}) => tools.find(t => t.name === name)!.handler({ args, ctx: {} as never });
  return { options, tools, call, run };
}

it('keeps phone tools absent with the gate off, without phone options and in production', async () => {
  const { options, tools, run } = host();
  await (await mountAgentDoor({ ...options, enabled: false })).close();
  expect(tools).toEqual([]);
  const { phone: _phone, ...without } = options;
  await (await mountAgentDoor(without)).close();
  await (await mountAgentDoor({ ...options, dev: false, enabled: true, env: { JINI_AGENT_DOOR: '1' } })).close();
  expect(tools.map(t => t.name)).toEqual(Array(2).fill(['approvals.list', 'approvals.answer']).flat());
  expect(run).not.toHaveBeenCalled();
});

it('mounts all eight tools, delivers typed content and releases the simulator once on unmount', async () => {
  const { options, tools, call, run } = host();
  const door = await mountAgentDoor(options);
  expect(tools.filter(t => t.name.startsWith('phone.')).map(t => t.name)).toEqual(
    ['list', 'open_url', 'screenshot', 'tap', 'type', 'swipe', 'read', 'logs'].map(n => 'phone.' + n));
  try {
    expect(await call('phone.screenshot')).toEqual({ content: [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }] });
    expect(await call('phone.tap', { x: 1, text: 'x' })).toMatchObject({ isError: true, structuredContent: { code: 'invalid_input' } });
    expect(await call('phone.logs')).toEqual([]);
  } finally { await Promise.all([door.close(), door.close()]); }
  expect(run.mock.calls.filter(c => c.includes('shutdown'))).toEqual([['xcrun', 'simctl', 'shutdown', first]]);
});

it('waits for boot readiness, then opens installed Expo Go', async () => {
  const { session, run } = setup(false, async (_, ...args) => {
    if (args.includes('get_app_container')) return Buffer.from('/Applications/Exponent.app\n');
    return Buffer.alloc(0);
  });
  try {
    await session.run({ kind: 'open_url', url: 'exp://localhost:8081' });
    expect(run.mock.calls.slice(-3)).toEqual([
      ['xcrun', 'simctl', 'bootstatus', first],
      ['xcrun', 'simctl', 'get_app_container', first, 'host.exp.Exponent'],
      ['xcrun', 'simctl', 'openurl', first, 'exp://localhost:8081'],
    ]);
  } finally { await session.close(); }
});

it('bounds Android logs by count and timestamp and opens installed Expo Go', async () => {
  const { session, run } = setup(true, async (_, ...args) => {
    if (args.includes('packages')) return Buffer.from('package:host.exp.exponent\n');
    return Buffer.from('1699999999.123 old\n1700000000.000 new\n');
  });
  await session.run({ kind: 'open_url', url: 'exps://example.org' });
  expect(run.mock.calls.slice(-2)).toEqual([
    ['adb', '-s', 'emulator-5554', 'shell', 'pm', 'list', 'packages', 'host.exp.exponent'],
    ['adb', '-s', 'emulator-5554', 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', "'exps://example.org'"],
  ]);
  expect(await session.run({ kind: 'logs', lines: 200, sinceMs: 1700000000000 })).toEqual(['1700000000.000 new']);
  expect(run).toHaveBeenLastCalledWith('adb', '-s', 'emulator-5554', 'logcat', '-d', '-t', '200', '-v', 'epoch');
});

it('installs synchronous exit cleanup only for a successful boot and removes it on close', async () => {
  const before = process.listeners('exit');
  const { session, shutdownSync } = setup();
  await session.run(screenshot);
  const hooks = process.listeners('exit').filter(fn => !before.includes(fn));
  try {
    expect(hooks).toHaveLength(1);
    hooks[0]!(0);
    expect(shutdownSync.mock.calls).toEqual([[first]]);
  } finally { await session.close(); }
  expect(process.listeners('exit')).toEqual(before);
});

it('discovers a cold Android AVD, routes to its adb serial and stops only the launched process', async () => {
  const run = vi.fn<Run>(async (binary, ...args) => {
    if (binary === 'xcrun') throw new PhoneError('missing_binary', 'xcrun');
    if (binary === 'emulator') return Buffer.from('Pixel_8_API_35\n');
    if (args.includes('screencap')) return png;
    return Buffer.from('List of devices attached\n');
  });
  const stop = vi.fn();
  const launch = vi.fn(async () => ({ serial: 'emulator-5554', stop, exited: Promise.resolve() }));
  const session = createPhoneSession(createPhoneBackend({}, { run, shutdownSync: vi.fn() }, launch));
  try {
    expect(await session.run(screenshot)).toEqual(png);
    expect(await session.run(screenshot)).toEqual(png);
    expect(launch.mock.calls).toEqual([[{}, run, 'Pixel_8_API_35']]);
    expect(run).toHaveBeenLastCalledWith('adb', '-s', 'emulator-5554', 'exec-out', 'screencap', '-p');
  } finally { await session.close(); }
  expect(stop).toHaveBeenCalledTimes(1);
});

it('leaves an already booted iOS simulator running on idle and close', async () => {
  vi.useFakeTimers();
  const run = vi.fn<Run>(async (binary, ...args) => {
    if (binary === 'adb') throw new PhoneError('missing_binary', 'adb');
    if (args[0] === 'xcdevice') return Buffer.from('[]');
    if (args[1] === 'list') return Buffer.from(fixture('simctl.json').toString().replace('Shutdown', 'Booted'));
    return png;
  });
  const shutdownSync = vi.fn();
  const session = createPhoneSession(createPhoneBackend({}, { run, shutdownSync }));
  await session.run(screenshot);
  await vi.advanceTimersByTimeAsync(600_000);
  await session.close();
  expect(run.mock.calls.filter(args => args[1] === 'simctl')).toEqual([
    ['xcrun', 'simctl', 'list', 'devices', '--json'],
    ['xcrun', 'simctl', 'io', first, 'screenshot', '--type=png', '-'],
  ]);
  expect(shutdownSync).not.toHaveBeenCalled();
});

it('does not adopt a simulator if another process wins the boot race', async () => {
  const { session, run } = setup(false, async (_, ...args) => {
    if (args.includes('boot')) throw new PhoneError('command_failed', 'Already booted');
    return Buffer.alloc(0);
  });
  await expect(session.run(screenshot)).rejects.toThrow('Already booted');
  await session.close();
  expect(run.mock.calls.filter(args => args.includes('shutdown'))).toEqual([]);
});

it('reports a missing device tool through the mounted MCP error envelope', async () => {
  const { options, call } = host();
  const door = await mountAgentDoor({ ...options, phone: { binaries: {
    adb: '/no-such-sdk/adb', xcrun: '/no-such-sdk/xcrun',
  } } });
  try {
    expect(await call('phone.list')).toMatchObject({
      isError: true, structuredContent: { code: 'missing_binary' },
      content: [{ type: 'text', text: expect.stringMatching(/xcrun.*Install Xcode.*adb.*Install Android SDK/) }],
    });
  } finally { await door.close(); }
});
