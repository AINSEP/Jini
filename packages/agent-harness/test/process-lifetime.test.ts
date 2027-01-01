import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startOpenCode } from '../src/adapters/opencode/process.js';

const adapter = new URL('../src/adapters/opencode/process.ts', import.meta.url);

// The CLI launcher passes "serve" as its first argument. Node runs this fixture as a script.
// Its connection lets the test observe exit and release the worker even when an assertion fails.
const workerScript = `
  const { connect } = require('node:net');
  const socket = connect(Number(process.env.WORKER_PROBE_PORT), '127.0.0.1');
  socket.on('close', () => process.exit());
  socket.on('error', () => process.exit(1));
  socket.on('connect', () => console.log('listening on http://127.0.0.1:12345'));
`;

const ownerScript = `
  const [adapter, directory] = process.argv.slice(2);
  const { startOpenCode } = await import(adapter);
  await startOpenCode({
    binary: process.execPath, cwd: directory, home: directory,
    env: process.env, apiKey: 'fixture-key', config: {},
  });
  process.send('ready');
`;

test('terminating the worker host closes the worker connection', async t => {
  assert.equal(typeof startOpenCode, 'function');
  const directory = await mkdtemp(join(tmpdir(), 'worker-lifetime-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const listener = createServer();
  let worker: Socket | undefined;
  t.after(() => {
    worker?.destroy();
    listener.close();
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const address = listener.address();
  assert.ok(address && typeof address === 'object');

  const ownerEntry = join(directory, 'owner.mjs');
  await Promise.all([
    writeFile(ownerEntry, ownerScript),
    writeFile(join(directory, 'serve'), workerScript),
  ]);
  const startup = { signal: AbortSignal.timeout(20_000) };
  const connected = once(listener, 'connection', startup).then(([socket]: [Socket]) => {
    worker = socket;
    return socket;
  });
  const owner = fork(ownerEntry, [adapter.href, directory], {
    env: { ...process.env, WORKER_PROBE_PORT: String(address.port) },
  });
  t.after(() => {
    if (owner.exitCode === null && owner.signalCode === null) owner.kill('SIGKILL');
  });
  const [socket, [message]] = await Promise.all([connected, once(owner, 'message', startup)]);
  assert.equal(message, 'ready');
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(5_000) });
  const exited = once(owner, 'exit', { signal: AbortSignal.timeout(5_000) });
  assert.ok(owner.kill('SIGTERM'));
  await Promise.all([closed, exited]);
});
