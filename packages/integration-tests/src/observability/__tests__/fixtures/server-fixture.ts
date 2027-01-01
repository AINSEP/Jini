import { buildObservabilityRegistrations } from '@jini-ai/observability/tool-registrations';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ObservabilityRoute } from '@jini-ai/core/contracts/observability-module';
import { markRequestRoute, trackNodeRequest } from '@jini-ai/http-kit/observability';
import { mountObservabilityRoutes } from '@jini-ai/observability/routes';
import { createObservabilityServer } from '@jini-ai/observability/server';
import { openDefaultLocalTrace } from '@jini-ai/provider-plugins/observability-sqlite-trace/default';
import { openSqliteTraceDatabase, openSqliteTraceReadConnection } from '@jini-ai/provider-plugins/observability-sqlite-trace/load';
import { crashAgent, recordRangeExamples, recordReleaseExample, runAi, runJobs } from './events.js';

const [dataDir, appVersion, mode] = process.argv.slice(2) as [string, string, 'baseline' | 'live' | 'paused' | 'desktop' | 'faults'];
const role = mode === 'desktop' ? 'main' : 'site-server';
const startupAt = Date.now();
const settingsPath = join(dataDir, 'fixture-settings.json');
const settings = (): { maxAgeMs: number } | undefined => existsSync(settingsPath)
  ? JSON.parse(readFileSync(settingsPath, 'utf8')) as { maxAgeMs: number }
  : undefined;
const obs = createObservabilityServer({
  appName: 'observability-fixture', dataDir,
  openStore: (required, options) => openDefaultLocalTrace(required, {
    ...options, open: openSqliteTraceDatabase, openReader: openSqliteTraceReadConnection,
  }),
}, {
  role, sampling: { intervalMs: 50 }, freezes: false, warnings: false,
  store: { appVersion, commit: mode === 'baseline' ? 'fixture-a' : 'fixture-b',
    retention: settings() ?? false, ...(mode === 'paused' ? { localProductAnalytics: false } : {}) },
});
const { recorder } = obs;
const db = new DatabaseSync(':memory:');
db.function('fixture_pause', () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 75));
const browserSource = readFileSync(join(dataDir, 'browser.js'), 'utf8');
const routes = new Map<string, ObservabilityRoute>();
let origin = '';
mountObservabilityRoutes({
  reader: obs.reader,
  host: { mount: route => { routes.set(`${route.method} /observability${route.path}`, route); } },
}, {
  clear: obs.clear, exportStatus: obs.exportStatus, losses: obs.readLosses,
  ingest: { observability: recorder.observability, signals: recorder, errorOrigin: 'browser' },
  origin: { originPolicy: { isSameOrigin: ({ req }) => req.headers?.origin === origin } },
});

async function requestOf(incoming: IncomingMessage, url: URL): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) chunks.push(chunk as Buffer);
  return new Request(url, { method: incoming.method ?? 'GET', headers: incoming.headers as Record<string, string>,
    ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }) });
}

async function send(out: ServerResponse, response: Response): Promise<void> {
  out.writeHead(response.status, Object.fromEntries(response.headers));
  out.end(Buffer.from(await response.arrayBuffer()));
}

function query(sql: string, table: string): void {
  const tracker = recorder.observability.trackDbQuery({ system: 'sqlite' });
  tracker.run(() => db.prepare(sql).get());
  tracker.end({ operation: 'select', table });
}

async function work(url: URL): Promise<Response> {
  switch (url.pathname) {
    case '/fixture':
      return new Response('<!doctype html><button id="fail">Fail</button><button id="finish">Finish</button><script type="module" src="/browser.js"></script>',
        { headers: { 'content-type': 'text/html' } });
    case '/browser.js':
      return new Response(browserSource, { headers: { 'content-type': 'text/javascript' } });
    case '/query':
      query('SELECT 1', 'fast');
      query('SELECT fixture_pause()', 'slow');
      return Response.json({ queried: 2 });
    case '/outside': {
      const target = new URL('/health', origin).href;
      const tracker = recorder.observability.trackOutboundCall({ method: 'GET', url: target });
      const response = await tracker.run(() => fetch(target));
      tracker.end({ statusCode: response.status });
      return Response.json({ status: response.status });
    }
    case '/health':
      return Response.json({ recording: obs.recording });
    case '/jobs':
      await runJobs(recorder);
      return Response.json({ finished: 2 });
    case '/agent':
      await crashAgent(recorder);
      return Response.json({ crashed: true });
    case '/ai':
      runAi(recorder, Date.now() - 100);
      return Response.json({ finished: true });
    default:
      return new Response(null, { status: 404 });
  }
}

function loadInvoice(): void {
  db.prepare('SELECT total FROM invoices').get();
}

async function invoice(): Promise<Response> {
  const operation = recorder.observability.trackDbQuery({ system: 'sqlite' });
  try {
    operation.run(loadInvoice);
    operation.end({ operation: 'select', table: 'invoices' });
    return new Response('Loaded');
  } catch (cause) {
    operation.end({ operation: 'select', table: 'invoices', error: cause });
    const error = new Error('Invoice data unavailable', { cause });
    await recorder.observability.reportError({ error, context: { operation: 'invoice.load' } });
    return new Response('Invoice data unavailable. Try again later.', { status: 503 });
  }
}

async function dispatch(incoming: IncomingMessage, out: ServerResponse): Promise<void> {
  const url = new URL(incoming.url!, origin);
  const route = routes.get(`${incoming.method} ${url.pathname}`);
  if (route) return send(out, await route.handler({ request: await requestOf(incoming, url), params: {} }));
  if (url.pathname === '/settings/retention') {
    if (incoming.method === 'GET') return send(out, Response.json(settings() ?? null));
    const value = await (await requestOf(incoming, url)).json() as { maxAgeMs: number };
    if (!Number.isSafeInteger(value.maxAgeMs) || value.maxAgeMs < 1) return send(out, new Response(null, { status: 400 }));
    writeFileSync(settingsPath, JSON.stringify({ maxAgeMs: value.maxAgeMs }));
    return send(out, Response.json(settings()));
  }
  if (mode === 'faults' && url.pathname === '/seed-refusal') {
    markRequestRoute({ response: out, pattern: '/seed-refusal' });
    const tracking = trackNodeRequest({ incoming, out, observability: recorder.observability });
    return tracking.run(() => send(out, new Response(null, { status: 403 })));
  }
  if (url.pathname === '/invoice') {
    markRequestRoute({ response: out, pattern: '/invoice' });
    const request = trackNodeRequest({ incoming, out, observability: recorder.observability });
    return request.run(async () => send(out, await invoice()));
  }
  if (url.pathname !== '/query') return send(out, await work(url));
  markRequestRoute({ response: out, pattern: '/query' });
  const tracking = trackNodeRequest({ incoming, out, observability: recorder.observability });
  return tracking.run(async () => send(out, await work(url)));
}

const server = createServer((incoming, out) => {
  void dispatch(incoming, out).catch(() => {
    out.statusCode = 500;
    out.end('Fixture request failed');
  });
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Fixture did not bind TCP');
origin = `http://127.0.0.1:${address.port}`;
recorder.record({ kind: 'startup_step', step: 'server', name: 'listen', role,
  startedAt: startupAt, durationMs: Date.now() - startupAt, outcome: 'ready', errorCode: null });
if (mode === 'baseline' || mode === 'live') recordReleaseExample(recorder, startupAt, mode === 'baseline' ? 10 : 40);
if (mode === 'baseline') {
  recordRangeExamples(recorder, startupAt);
  // Older launches measured page loads before they could report a completed view.
  recorder.observability.recordFinished!({ kind: 'page', name: 'page.load', startedAt: startupAt,
    durationMs: 27, outcome: 'ok', failed: false });
}
await obs.reader.readTimings({ since: 0 });
let stopping = false;
function shutdown(): void {
  if (stopping) return;
  stopping = true;
  server.close(() => {
    db.close();
    void obs.close().catch(() => { process.exitCode = 1; }).finally(() => {
      if (process.connected) process.disconnect?.();
    });
  });
}
process.once('SIGTERM', shutdown);
process.once('disconnect', shutdown);
if (mode === 'faults') {
  try { await (await import('./faults.js')).checkFixture(obs, db, origin, dataDir); }
  finally { shutdown(); }
}
// The parent can send SIGTERM as soon as it receives the ready message.
if (mode !== 'faults' && process.connected) {
  process.send?.({ origin }, error => { if (error) shutdown(); });
} else {
  shutdown();
}

// Only the parent process can invoke fixture tools. The HTTP side uses the normal data routes.
const tools = buildObservabilityRegistrations({
  workspaceId: 'fixture', traceTimings: obs.reader, ...(obs.clear ? { clearTrace: obs.clear } : {}),
  authorize: async () => ({ allowed: true, reason: 'matched' }),
});
process.on('message', async ({ name, input }: { name: string; input: object }) => {
  const tool = tools.find(entry => entry.descriptor.id === name);
  if (!tool) throw new Error('Missing fixture tool ' + name);
  const result = await tool.handler({ executionId: 'check', principal: { id: 'owner' }, run: { id: 'comparison' },
    input, signal: AbortSignal.timeout(5000) });
  process.send?.({ result });
});
