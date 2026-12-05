// Plain Node in an external consumer so package files, export maps, and HTTP wiring are all exercised.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import Database from 'better-sqlite3';
import { createBuiltInFeatures, createLocalNodeDaemon } from '@jini-ai/server';
import { definePack } from '@jini-ai/core';
import { jsonErrorResponse } from '@jini-ai/core/contracts/server';
import { createRecordingObservability, createRecordingReporter } from '@jini-ai/core/errors/testing';
import { createExpressErrorResponder, createReporterRouteInternalError, defineRawRoute, mountRawRoute } from '@jini-ai/http-kit';
import { createFileLockPort, createAtomicWriterPort } from '@jini-ai/node-adapters/fs';
import { createProcessControlPort, nodeSpawnPort, nodeCommandShell } from '@jini-ai/node-adapters/process';
import { backupOriginalOnce, withFileLock, writeFileAtomicAsync, writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
import { listProcessSnapshots, stopProcesses, waitForProcessExit } from '@jini-ai/platform/process';
import { createSystemClock } from '@jini-ai/platform/system';

const privateText = 'packed-path-canary';
const ids = [1, 2, 3, 4, 5, 6, 7, 8].map(id => `ERR-AAAA-BBBB-CCCC-000${id}`);
const catalog = ['health', 'runs', 'agents', 'hostTools', 'modelProxy', 'activeContext', 'terminal', 'daemonDb', 'toolCatalog',
  'delegatedToolCalls', 'connectors', 'research', 'remoteRunEvents', 'memory', 'routines', 'media', 'frontendSessions', 'daemonStatus'];
const request = (base, path, options = {}) => fetch(base + path, { signal: AbortSignal.timeout(5000), ...options });
const osPorts = {
  spawn: nodeSpawnPort,
  processes: createProcessControlPort({ functions: { listProcessSnapshots, stopProcesses, waitForProcessExit } }),
  fileLock: createFileLockPort({ withFileLock }),
  writer: createAtomicWriterPort({ backupOriginalOnce, writeFileAtomicAsync, writeJsonFileAtomicAsync }),
  commandShell: nodeCommandShell,
  clock: createSystemClock(),
};

function ports() {
  const { reporter, entries, reports } = createRecordingReporter({ ids, iso: '2026-01-01T00:00:00Z' });
  const { observability } = createRecordingObservability();
  return { reporter, entries, reports, errors: { reporter, observability } };
}

function assertIncidents({ state, expected }) {
  assert.deepEqual(state.entries.map(entry => entry.meta.errorId), expected, 'local records carry the exact owning references');
  assert.deepEqual(state.reports.map(report => report.context.incidentId), expected, 'provider admission carries those IDs once');
}

async function assertInternal({ response, id }) {
  assert.equal(response.status, 500);
  const { error } = await response.json();
  assert.equal(error.code, 'INTERNAL_ERROR');
  assert.equal(error.requestId, id, 'the reply carries the owning incident');
  assert.ok(error.message.includes(id));
  assert.ok(!JSON.stringify(error).includes(privateText));
}

const rawThrow = app => app.get('/api/packed-throw', () => { throw new Error(privateText); });

async function assertPerimeter({ base, state }) {
  const malformed = await request(base, '/api/packed-throw', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: '{',
  });
  assert.deepEqual([malformed.status, await malformed.json()], [400, { error: { code: 'BAD_REQUEST', message: 'Send a valid JSON request body.' } }]);
  assertIncidents({ state, expected: [] });
  await assertInternal({ response: await request(base, '/api/packed-throw'), id: ids[0] });
  assertIncidents({ state, expected: [ids[0]] });
}

async function runPreset({ dataDir }) {
  const state = ports();
  const pack = definePack({ name: 'packed-probe', deps: [], services: () => ({}) }, {
    http: ({ app }) => app.get('/api/packed-probe', (_req, res) => res.json({ probe: 'caller pack' })),
  });
  const daemon = await createLocalNodeDaemon({ dataDir, open: path => new Database(path), packs: [pack], errors: state.errors,
    osPorts, toolTurns: {}, proxyProviders: [], baseUrlGuard: { validate: () => null },
    httpExtensions: [rawThrow], discoveryFile: false, env: {} });
  try {
    const probe = await request(daemon.url, '/api/packed-probe');
    assert.deepEqual([probe.status, await probe.json()], [200, { probe: 'caller pack' }]);
    await assertPerimeter({ base: daemon.url, state });
  } finally {
    await daemon.stop();
  }
}

function rawFixtures({ app, state }) {
  const mount = (path, handle) => mountRawRoute({ app, deps: {}, spec: defineRawRoute({ method: 'get', path, handle }),
    adapter: { errors: state.errors, originPolicy: { isSameOrigin: () => true } } });
  const report = createReporterRouteInternalError({ reporter: state.reporter });
  mount('/bare', () => jsonErrorResponse({ error: { code: 'INTERNAL_ERROR', message: privateText, requestId: 'ERR-FFFF-FFFF-FFFF-FFFF' } }));
  mount('/reported', () => jsonErrorResponse({
    error: report({ report: { error: new Error(privateText) }, logSource: 'Read fixture', message: 'The fixture could not be read.' }),
  }));
  let stream;
  mount('/stream', () => new Response(new ReadableStream({ start(controller) {
    stream = controller;
    controller.enqueue(new TextEncoder().encode('first frame'));
  } })));
  let start;
  const started = new Promise(resolve => { start = resolve; });
  let noteEnd;
  const ended = new Promise(resolve => { noteEnd = resolve; });
  const originalTrack = state.errors.observability.trackOperation;
  state.errors.observability = { trackOperation(operation) {
    const scope = originalTrack(operation);
    return { ...scope, end: outcome => { if (operation.attributes?.['http.route'] === '/disconnect') noteEnd(outcome); scope.end(outcome); } };
  } };
  mount('/disconnect', (_required, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    start();
  }));
  return { started, ended, breakStream: () => stream.error(new Error(privateText)) };
}

async function assertRawRoutes({ base, state, controls }) {
  await assertInternal({ response: await request(base, '/bare'), id: ids[1] });
  await assertInternal({ response: await request(base, '/reported'), id: ids[2] });
  assertIncidents({ state, expected: ids.slice(0, 3) });
  const streamed = await request(base, '/stream');
  assert.equal(streamed.status, 200);
  const reader = streamed.body.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'first frame');
  controls.breakStream();
  // Node deep-compares nested assertion objects. Match the socket error code without its connection metadata.
  await assert.rejects(reader.read(), error => {
    assert.deepEqual([error.name, error.cause?.code], ['TypeError', 'UND_ERR_SOCKET']);
    return true;
  });
  assert.equal(state.entries.at(-1).meta.step, 'Write response');
  assertIncidents({ state, expected: ids.slice(0, 4) });
  const controller = new AbortController();
  const aborted = assert.rejects(request(base, '/disconnect', { signal: controller.signal }), { name: 'AbortError' });
  await controls.started;
  controller.abort();
  await aborted;
  assert.deepEqual(await controls.ended, { outcome: 'cancelled', failed: false, attributes: { 'http.status_code': 499 } });
  assertIncidents({ state, expected: ids.slice(0, 4) });
}

async function runEmbedded() {
  const app = express();
  const state = ports();
  app.use(express.json());
  rawThrow(app);
  const controls = rawFixtures({ app, state });
  app.use(createExpressErrorResponder({ reporter: state.reporter }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    await assertPerimeter({ base, state });
    await assertRawRoutes({ base, state, controls });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

assert.deepEqual(createBuiltInFeatures().map(feature => feature.id), catalog);
const dataDir = mkdtempSync(join(tmpdir(), 'jini-packed-daemon-data-'));
try {
  await runPreset({ dataDir });
  await runEmbedded();
  console.log('packed HTTP contract verified');
} finally {
  rmSync(dataDir, { recursive: true, force: true });
}
