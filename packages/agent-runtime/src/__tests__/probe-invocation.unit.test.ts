import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { execAgentFile } from '../invocation.js';
import { defaultModelDiscoveryDeps } from '../model-discovery-adapters.js';

it('retains the process slot after abort rejection until the child closes', async () => {
  const child = Object.assign(new EventEmitter(), { pid: 123, exitCode: null, signalCode: null });
  let reject!: (error: Error) => void;
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const firstResult = Object.assign(new Promise<{ stdout: string; stderr: string }>((_resolve, fail) => { reject = fail; }), { child: child as unknown as ChildProcess });
  let calls = 0;
  const execute: NonNullable<NonNullable<Parameters<typeof execAgentFile>[1]>['execute']> = () => {
    calls++; started();
    return calls === 1 ? firstResult : Object.assign(Promise.resolve({ stdout: 'ok', stderr: '' }), { child: Object.assign(new EventEmitter(), { pid: 456, exitCode: 0, signalCode: null }) as unknown as ChildProcess });
  };
  const first = execAgentFile({ command: '/fake-cli', args: ['models'] }, { execute });
  const rejected = expect(first).rejects.toThrow('aborted');
  await ready;
  const second = execAgentFile({ command: '/fake-cli', args: ['--version'] }, { execute });
  reject(new Error('aborted'));
  await Promise.resolve(); await Promise.resolve();
  expect(calls).toBe(1);
  child.emit('close', null, 'SIGKILL');
  await rejected;
  expect(await second).toEqual({ stdout: 'ok', stderr: '' });
  expect(calls).toBe(2);
});

// Stryker L3 (F3): the exact default options and the "already finished child" short-circuit.
it('defaults to SIGKILL and the OS tmpdir, and lets the caller override both', async () => {
  const seen: Array<Record<string, unknown>> = [];
  const execute: NonNullable<NonNullable<Parameters<typeof execAgentFile>[1]>['execute']> = (input) => {
    seen.push(input.options as Record<string, unknown>);
    return Object.assign(Promise.resolve({ stdout: '', stderr: '' }), { child: undefined as unknown as ChildProcess });
  };
  await execAgentFile({ command: '/fake-cli', args: ['--version'] }, { execute });
  await execAgentFile({ command: '/fake-cli', args: ['x'] }, { execute, options: { cwd: '/w', killSignal: 'SIGTERM' } });
  const { tmpdir } = await import('node:os');
  expect(seen[0]).toMatchObject({ killSignal: 'SIGKILL', cwd: tmpdir() });
  expect(seen[1]).toMatchObject({ killSignal: 'SIGTERM', cwd: '/w' });
});

it.each([
  ['exited', { pid: 1, exitCode: 0, signalCode: null }],
  ['signaled', { pid: 1, exitCode: null, signalCode: 'SIGTERM' }],
  ['never spawned (no pid)', { pid: undefined, exitCode: null, signalCode: null }],
])('does not wait for close on a child that already %s', async (_label, state) => {
  const child = Object.assign(new EventEmitter(), state);
  const execute: NonNullable<NonNullable<Parameters<typeof execAgentFile>[1]>['execute']> = () =>
    Object.assign(Promise.resolve({ stdout: 'done', stderr: '' }), { child: child as unknown as ChildProcess });
  await expect(execAgentFile({ command: '/fake-cli', args: [] }, { execute })).resolves.toEqual({ stdout: 'done', stderr: '' });
});

// execFile's timeout and abort reach only the direct child; a helper it started would keep running.
it.skipIf(process.platform === 'win32')('stops the whole process group of a probe that times out', async () => {
  const signalled = vi.spyOn(process, 'kill').mockImplementation(() => true);
  try {
    const child = Object.assign(new EventEmitter(), { pid: 4321, exitCode: null as number | null, signalCode: null });
    const seen: Array<Record<string, unknown>> = [];
    const execute: NonNullable<NonNullable<Parameters<typeof execAgentFile>[1]>['execute']> = (input) => {
      seen.push(input.options as Record<string, unknown>);
      const pending = new Promise<{ stdout: string; stderr: string }>((_resolve, fail) => {
        setTimeout(() => { child.exitCode = 1; child.emit('close'); fail(new Error('timed out')); }, 20);
      });
      return Object.assign(pending, { child: child as unknown as ChildProcess });
    };
    await expect(execAgentFile({ command: '/fake-cli', args: ['models'] }, { execute, options: { timeout: 5 } })).rejects.toThrow('timed out');
    expect(seen[0]).toMatchObject({ detached: true });
    expect(signalled).toHaveBeenCalledWith(-4321, 'SIGKILL');
  } finally {
    signalled.mockRestore();
  }
});

function canConnect(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

it.skipIf(process.platform === 'win32').each([false, true])('stops a real helper when a metadata probe with stdin=%s is aborted', async stdin => {
  const folder = await mkdtemp(join(tmpdir(), 'probe-helper-'));
  const ready = join(folder, 'helper.json');
  const controller = new AbortController();
  const server = `
    const server = require('node:net').createServer();
    server.listen(0, '127.0.0.1', () => {
      require('node:fs').writeFileSync(process.argv[1], JSON.stringify({ pid: process.pid, port: server.address().port }));
    });`;
  const runner = `
    require('node:child_process').spawn(process.execPath, ['-e', process.argv[1], process.argv[2]], { stdio: 'ignore' });
    setInterval(() => {}, 1000);`;
  const args = ['-e', runner, server, ready];
  const probe = stdin
    ? defaultModelDiscoveryDeps.process.run({ context: { executable: process.execPath, cwd: folder, env: process.env }, args, stdin: '', signal: controller.signal, timeoutMs: 15_000 })
    : execAgentFile({ command: process.execPath, args }, { options: { signal: controller.signal, timeout: 15_000 } });
  const outcome = probe.catch((error: unknown) => error);
  let helper: { pid: number; port: number } | undefined;
  try {
    helper = await vi.waitFor(async () => JSON.parse(await readFile(ready, 'utf8')) as { pid: number; port: number }, { timeout: 10_000 });
    expect(await canConnect(helper.port)).toBe(true);
    controller.abort();
    expect(await outcome).toMatchObject({ name: 'AbortError' });
    await vi.waitFor(async () => expect(await canConnect(helper!.port)).toBe(false));
  } finally {
    controller.abort();
    await outcome;
    if (helper && await canConnect(helper.port)) process.kill(helper.pid, 'SIGKILL');
    await rm(folder, { recursive: true, force: true });
  }
}, 25_000);
