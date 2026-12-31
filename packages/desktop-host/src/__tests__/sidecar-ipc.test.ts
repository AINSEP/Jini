import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createNodeIpcChannel } from "@jini-ai/sidecar/supervisor/node";
import { expect, it } from 'vitest';
import { createNodeSidecarLauncher } from '../sidecar.js';

const launcher = createNodeSidecarLauncher({});
// Startup of a real Node process can be delayed by the Cloud scheduler. The deadline
// regression supplies its own short readiness limit and kill grace period.
const processTestBudgetMs = 30_000;
const launch = (script: string, readyTimeoutMs = 15_000) => launcher.launchIpc({
  command: process.execPath, args: ['-e', script], readyTimeoutMs,
  parseReady: message => message === 'ready' ? message : undefined,
});

it('ignores unrelated IPC messages and reports native close after disconnect-first shutdown', async () => {
  const handle = await launch(`
    process.send('unrelated');
    process.once('disconnect', () => process.exit(42));
    process.send('ready');
  `);
  try {
    expect(await handle.ready).toBe('ready');
    expect(handle.isRunning).toBe(true);
    const shutdown = handle.shutdown({}, { gracefulTimeoutMs: 10_000 });
    expect(handle.shutdown({})).toBe(shutdown);
    await shutdown;
    expect(await handle.closed).toEqual({ code: 42, signal: null });
  } finally {
    await handle.shutdown({});
  }
}, processTestBudgetMs);

it('rejects when a quiet child misses its readiness deadline and kills a child that ignores disconnect', async () => {
  const handle = await launch('setInterval(() => {}, 1000)', 300);
  try {
    await expect(handle.ready).rejects.toThrow('Timed out waiting for sidecar IPC readiness');
  } finally {
    await handle.shutdown({}, { gracefulTimeoutMs: 50 });
  }
  expect(await handle.closed).toEqual({ code: null, signal: 'SIGKILL' });
  expect(handle.isRunning).toBe(false);
}, processTestBudgetMs);

it('reports early native close when a child exits without a handoff', async () => {
  const handle = await launch('process.exit(7)');
  await expect(handle.ready).rejects.toThrow('Sidecar exited before reporting IPC readiness');
  expect(await handle.closed).toEqual({ code: 7, signal: null });
  await handle.shutdown({});
}, processTestBudgetMs);

it('relays child stderr through its parent process', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'desktop-ipc-'));
  const script = join(directory, 'launcher.mjs');
  try {
    // Execute the TypeScript launcher with Node's type stripper to observe inherited stderr end to end.
    const source = new URL('../sidecar.ts', import.meta.url);
    await writeFile(script, `
      import { createNodeSidecarLauncher } from ${JSON.stringify(source.href)};
      const child = await createNodeSidecarLauncher({}).launchIpc({
        command: process.execPath,
        args: ['-e', "process.stderr.write('inherited-marker'); process.send('ready');"],
        inheritStderr: true,
        parseReady: message => message,
      });
      await child.ready;
      await child.closed;
    `);
    const host = spawn(process.execPath, [script], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    host.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const exit = await new Promise(resolve => host.once('close', resolve));
    expect(exit).toBe(0);
    expect(stderr).toContain('inherited-marker');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, processTestBudgetMs);

it('exchanges requests and releases pending replies on shutdown', async () => {
  const handle = await launch(`
    process.on('message', ({ id, payload }) => {
      if (payload === 'ping') process.send({ jiniIpc: 1, kind: 'reply', id, ok: true, payload: 'pong' });
    });
    process.send('ready');
  `);
  const channel = createNodeIpcChannel({ peer: handle.peer });
  try {
    await handle.ready;
    await expect(channel.request({ payload: 'ping' })).resolves.toBe('pong');
    const pending = expect(channel.request({ payload: 'wait' })).rejects.toThrow(/disconnect/i);
    await handle.shutdown({});
    await pending;
    await handle.closed;
    expect(handle.peer.connected).toBe(false);
  } finally {
    channel.dispose({});
    await handle.shutdown({});
  }
}, processTestBudgetMs);
