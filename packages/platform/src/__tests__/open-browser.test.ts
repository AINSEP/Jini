import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { beforeEach, expect, it, vi } from 'vitest';
import { openBrowser } from '../open-browser.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

function launcher() {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  vi.mocked(spawn).mockReturnValue(child as never);
  return child;
}

beforeEach(() => vi.clearAllMocks());

it.each([
  ['darwin', /\/usr\/bin\/open$/, []],
  ['win32', /System32\\rundll32\.exe$/, ['url.dll,FileProtocolHandler']],
  ['linux', /^xdg-open$/, []],
] as const)('launches on %s with an isolated argument', async (platform, executable, args) => {
  const child = launcher();
  const url = 'https://example.test/?a=one&b=two';
  const opening = openBrowser({ url }, { platform });
  expect(spawn).toHaveBeenCalledWith(expect.stringMatching(executable), [...args, url],
    { shell: false, detached: true, stdio: 'ignore', windowsHide: true });
  expect(child.unref).toHaveBeenCalledOnce();
  child.emit('exit', 0);
  await expect(opening).resolves.toEqual({ ok: true });
});

it('refuses other schemes and resolves asynchronous launcher errors', async () => {
  await expect(openBrowser({ url: 'file:///document' })).resolves.toEqual({ ok: false, reason: 'invalid-url' });
  expect(spawn).not.toHaveBeenCalled();
  const child = launcher();
  const opening = openBrowser({ url: 'http://example.test' }, { platform: 'linux' });
  child.emit('error', new Error('unavailable'));
  await expect(opening).resolves.toEqual({ ok: false, reason: 'launch-failed' });
});

it('keeps the confirmation timer referenced so a command-line caller gets its result', async () => {
  const child = launcher();
  const timers = vi.spyOn(globalThis, 'setTimeout');
  const opening = openBrowser({ url: 'http://example.test' }, { platform: 'linux' });
  expect((timers.mock.results.at(-1)!.value as NodeJS.Timeout).hasRef()).toBe(true);
  child.emit('exit', 0);
  await opening;
  timers.mockRestore();
});
