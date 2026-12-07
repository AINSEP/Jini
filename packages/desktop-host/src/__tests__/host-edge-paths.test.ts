/**
 * Edge inputs at several host boundaries: an unparseable capture URL, an
 * empty POSIX launcher path and the default quit deadline timer.
 */
import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import { buildNodeToolchainShims } from '../node-toolchain/index.js';
import { routeQuitSignals } from '../shutdown/index.js';
import { isCaptureUrlAllowed } from '../url-capture.js';

it('refuses a capture URL that does not parse', () => {
  expect(isCaptureUrlAllowed({ url: 'http://[not-a-host', allowedOrigins: ['http://[not-a-host'] })).toBe(false);
  expect(isCaptureUrlAllowed({ url: 'relative/path', allowedOrigins: [] })).toBe(false);
});

it('refuses an empty Electron path for the POSIX launchers before building any script', () => {
  expect(() => buildNodeToolchainShims({ electronPath: '', npmRoot: '/opt/npm', platform: 'linux', generatedComment: '# generated', joinPath: ({ parts }) => parts.join('/') }))
    .toThrow('node-toolchain: electronPath must be a non-empty string.');
});

it('arms the force-exit deadline on the real timer when no timer is injected', async () => {
  const processLike = new EventEmitter();
  const calls: string[] = [];
  routeQuitSignals({
    processLike: { on: ({ signal, listener }) => processLike.on(signal, listener) },
    quit: () => { calls.push('quit'); },
    forceExit: () => { calls.push('force-exit'); },
    deadlineMs: 5,
  });
  processLike.emit('SIGTERM');
  expect(calls).toEqual(['quit']);
  await new Promise(resolve => setTimeout(resolve, 40));
  expect(calls).toEqual(['quit', 'force-exit']);
});
