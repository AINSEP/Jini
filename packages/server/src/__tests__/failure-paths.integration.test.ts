import { RoutineService } from '@jini-ai/daemon';
import { createSqliteRoutineStore, migrateJiniRoutines } from '@jini-ai/daemon/routines/sqlite';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { runMigrations } from '@jini-ai/db/migrate';
import { mountObservabilityRoutes } from '@jini-ai/observability/routes';
import { createObservabilityClient } from '@jini-ai/observability/client';
import type { ObservabilityRoute } from '@jini-ai/core/contracts/observability-module';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { getConversation, LEGACY_CHAT_DDL } from '@jini-ai/chat/store/legacy/sqlite';
import { markRequestRoute, trackNodeRequest } from '@jini-ai/http-kit/observability';
import { createHookRegistry } from '@jini-ai/plugins/host';
import { openDefaultLocalTrace } from '@jini-ai/provider-plugins/observability-sqlite-trace/default';
import { createDefaultLocalObservability } from '../observability/default.js';

function preset(dataDir: string, enabled: boolean) {
  return createDefaultLocalObservability({ appName: 'fixture', dataDir,
    openLocalTrace: enabled ? openDefaultLocalTrace : () => undefined });
}
type Host = ReturnType<typeof preset>;

function read(url: string) {
  return new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
    get(url, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body }));
      response.on('error', reject);
    }).on('error', reject);
  });
}

function failSave(): never {
  throw new Error('Draft is locked password=fixtureonly user@example.invalid');
}

function beforeSave() {
  const registry = createHookRegistry({ pluginSdkBinding: {
    hookIds: ['beforeSave'], beforeSaveHook: 'beforeSave', hookSemantics: { beforeSave: 'shared' },
    runtimeSdkVersion: '1.0.0', definePlugin: definition => ({ definition }), buildSdk: ({ sdk }) => sdk,
    readDefinedPlugin: () => null,
  } });
  registry.attach({ pluginId: 'draft', source: 'site', declaredFields: [], filter: failSave });
  return registry.runBeforeSave({ entry: { workspaceId: 'test', ext: {} } });
}

async function runTool(host: Host, db: Database.Database, url: string) {
  const query = host.observability.trackDbQuery({ system: 'sqlite' });
  const conversation = query.run(() => getConversation({ db, id: 'chat' }));
  query.end({ operation: 'select', table: 'conversations' });
  if (conversation?.title !== 'Unsent draft') throw new Error('Draft disappeared');
  const outbound = host.observability.trackOutboundCall({ method: 'GET', url });
  const result = await outbound.run(() => read(url));
  outbound.end({ statusCode: result.status! });
  return host.tracker.trace({ name: 'save_draft', run: beforeSave });
}

async function save(dataDir: string, enabled: boolean) {
  const host = preset(dataDir, enabled);
  const db = new Database(join(dataDir, 'chat.sqlite'));
  db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY); INSERT INTO projects VALUES ('project');" + LEGACY_CHAT_DDL);
  db.prepare('INSERT INTO conversations VALUES (?, ?, ?, ?, ?, ?)').run('chat', 'project', 'Unsent draft', 'design', 1, 1);
  let origin = '';
  const server = createServer((incoming, out) => {
    if (incoming.url === '/vendor') { out.end('ready'); return; }
    markRequestRoute({ response: out, pattern: '/save' });
    const tracking = trackNodeRequest({ incoming, out, observability: host.observability });
    void tracking.run(() => host.tracker.trace({ name: 'assistant', run: () =>
      host.tracker.trace({ name: 'edit_draft', run: () => runTool(host, db, origin + '/vendor') }) },
    { agent: { runId: 'draft' } })).then(() => out.end('ok'), error => {
      out.statusCode = 500;
      out.end(String(error).includes('Draft is locked') ? 'Draft is locked' : 'Unexpected failure');
    });
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No loopback address');
    origin = 'http://127.0.0.1:' + address.port;
    return await read(origin + '/save');
  } finally {
    server.close();
    db.close();
    await host.close();
  }
}

it.each([false, true])('preserves the draft and explains the failed nested tool with recording %s', async enabled => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-save-'));
  try {
    expect(await save(dir, enabled)).toEqual({ status: 500, body: 'Draft is locked' });
    using db = new DatabaseSync(join(dir, 'chat.sqlite'), { readOnly: true });
    expect(db.prepare('SELECT title FROM conversations').get()).toEqual({ title: 'Unsent draft' });
    if (!enabled) return;
    using trace = new DatabaseSync(join(dir, 'traces', 'fixture.sqlite'), { readOnly: true });
    const spans = trace.prepare('SELECT * FROM spans').all();
    const incidents = trace.prepare('SELECT * FROM errors').all();
    expect(incidents).toHaveLength(1);
    expect(new Set(spans.map(row => row.trace_id))).toEqual(new Set([incidents[0]!.trace_id]));
    expect(spans.map(row => row.kind).sort()).toEqual(['agent.run', 'db.query', 'http.outbound', 'http.request', 'operation', 'operation']);
    expect(incidents[0]!.stack).toMatch(/failSave.*failure-paths.integration.test.ts:\d+/);
    expect(JSON.stringify({ spans, incidents })).not.toMatch(/fixtureonly|user@example.invalid|Unsent draft/);
    using failures = new DatabaseSync(join(dir, 'failure-records', 'fixture.sqlite'), { readOnly: true });
    expect(failures.prepare('SELECT trace_id FROM errors').all()).toEqual([{ trace_id: incidents[0]!.trace_id }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const exportScript = fileURLToPath(new URL('./fixtures/failing-export.mjs', import.meta.url));
const reasons: Record<string, RegExp> = {
  startup: /unable to open database file/i,
  query: /no such table: absent/,
  worker: /Renderer failed/,
  child: /Export failed/,
  shutdown: /no transaction is active/,
};
const failures = {
  startup: (dir: string) => new DatabaseSync(join(dir, 'absent.sqlite'), { readOnly: true }),
  query: (dir: string) => {
    using db = new DatabaseSync(join(dir, 'data.sqlite'));
    db.prepare('SELECT * FROM absent').get();
  },
  worker: () => once(new Worker(exportScript), 'exit'),
  child: () => promisify(execFile)(process.execPath, [exportScript]),
  shutdown: () => {
    using db = new DatabaseSync(':memory:');
    db.exec('ROLLBACK');
  },
};

it.each(Object.entries(failures))('drains one %s failure on close', async (name, run) => {
  const dir = mkdtempSync(join(tmpdir(), 'trace-drain-'));
  const host = preset(dir, true);
  try {
    const off = preset(dir, false);
    await expect(off.tracker.trace({ name, run: async () => run(dir) })).rejects.toThrow(reasons[name]!);
    await off.close();
    await expect(host.tracker.trace({ name, run: async () => run(dir) })).rejects.toThrow(reasons[name]!);
    await host.close();
    using trace = new DatabaseSync(join(dir, 'traces', 'fixture.sqlite'), { readOnly: true });
    const rows = trace.prepare('SELECT operation, message, stack FROM errors').all();
    expect(rows[0]?.message).toMatch(reasons[name]!);
    if (name === 'worker' || name === 'child') {
      expect(String(rows[0]?.message) + rows[0]?.stack).toMatch(/writeExport.*failing-export.mjs:\d+/);
    }
    expect(rows).toMatchObject([{ operation: name, message: expect.stringMatching(/\S/), stack: expect.stringMatching(/:\d+:\d+/) }]);
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('records one 499 response when a reader abandons a partially streamed page', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trace-stream-'));
  const host = preset(dir, true);
  let complete!: () => void;
  const finished = new Promise<void>(resolve => { complete = resolve; });
  const server = createServer((incoming, out) => {
    markRequestRoute({ response: out, pattern: '/stream/:id' });
    const request = trackNodeRequest({ incoming, out, observability: host.observability });
    out.once('close', complete);
    request.run(() => out.write('first part'));
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No loopback address');
    const request = get('http://127.0.0.1:' + address.port + '/stream/private');
    const [response] = await once(request, 'response');
    const [chunk] = await once(response, 'data');
    expect(String(chunk)).toBe('first part');
    response.destroy();
    await finished;
    await host.close();
    using db = new DatabaseSync(join(dir, 'traces', 'fixture.sqlite'), { readOnly: true });
    expect(db.prepare('SELECT name, outcome FROM spans').all()).toEqual([{ name: 'GET /stream/:id', outcome: '499' }]);
  } finally {
    server.closeAllConnections();
    server.close();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('keeps the refused outbound connection linked to the operation that requested it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trace-outbound-'));
  const host = preset(dir, true);
  const vendor = createServer();
  try {
    vendor.listen(0, '127.0.0.1');
    await once(vendor, 'listening');
    const address = vendor.address();
    if (!address || typeof address === 'string') throw new Error('No loopback address');
    vendor.close();
    await once(vendor, 'close');
    const url = 'http://127.0.0.1:' + address.port + '/private';
    await expect(host.tracker.trace({ name: 'load_rates', run: async () => {
      const call = host.observability.trackOutboundCall({ method: 'GET', url });
      try { return await call.run(() => read(url)); }
      catch (error) { call.end({ error }); throw error; }
    } })).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    await host.close();
    using db = new DatabaseSync(join(dir, 'traces', 'fixture.sqlite'), { readOnly: true });
    const rows = db.prepare("SELECT e.message, s.name FROM errors e JOIN spans s USING(trace_id) WHERE s.kind='http.outbound'").all();
    expect(rows).toMatchObject([{ message: expect.stringContaining('ECONNREFUSED') }]);
    expect(JSON.stringify(rows)).not.toMatch(/private|127\.0\.0\.1/);
  } finally {
    if (vendor.listening) vendor.close();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function failurePage(host: Host) {
  const routes = new Map<string, ObservabilityRoute>();
  mountObservabilityRoutes({ reader: host.failureReader!, host: { mount: route => { routes.set(route.path, route); } } });
  let baseUrl = '';
  const server = createServer((incoming, out) => {
    const url = new URL(incoming.url!, baseUrl);
    const route = routes.get(url.pathname);
    if (!route || route.method !== 'GET') { out.writeHead(404).end(); return; }
    void Promise.resolve(route.handler({ request: new Request(url), params: {} })).then(async response => {
      out.writeHead(response.status, { 'content-type': 'application/json' }).end(await response.text());
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No loopback address');
  baseUrl = 'http://127.0.0.1:' + address.port;
  const client = createObservabilityClient({ baseUrl, fetch: async url => {
    const result = await read(url);
    return new Response(result.body, { status: result.status!, headers: { 'content-type': 'application/json' } });
  } });
  return { client, close: () => server.close() };
}

it('a scheduled chat save rejected by the plugin can be traced through the browser data client', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scheduled-chat-'));
  const host = preset(dir, true);
  const db = new Database(join(dir, 'scheduled.sqlite'));
  const kernel = sqliteKernel<unknown>({ source: db });
  const page = await failurePage(host);
  let service: RoutineService | undefined;
  try {
    db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY); INSERT INTO projects VALUES ('project');" + LEGACY_CHAT_DDL);
    db.prepare('INSERT INTO conversations VALUES (?, ?, ?, ?, ?, ?)').run('chat', 'project', 'Unsent draft', 'design', 1, 1);
    await migrateJiniRoutines({ kernel, runMigrations });
    const ports = createSqliteRoutineStore({ db, scope: 'workspace' });
    const job = await ports.store.create({ name: 'Save', prompt: '', target: { mode: 'create_each_run' },
      schedule: { kind: 'once', timezone: 'UTC', at: Date.now() + 700 }, job: { kind: 'draft', input: {} } },
    { creatorId: 'owner' });
    const run = async () => {
      if (!getConversation({ db, id: 'chat' })) throw new Error('Missing conversation');
      await beforeSave();
    };
    service = new RoutineService({ ...ports, handlers: [{ kind: 'draft', creationApproval: 'none',
      inputSchema: { type: 'object' }, start: () => ({
        completion: host.tracker.trace({ name: 'scheduled_save', run }).then(() => ({ status: 'succeeded' as const }), error => {
          if (!String(error).includes('Draft is locked')) throw error;
          return { status: 'failed' as const, errorCode: 'DRAFT_LOCKED', error: 'Draft is locked' };
        }),
      }) }] }, { holderId: 'chat-host' });
    service.start();
    await service.whenReady();
    await expect.poll(() => ports.store.getLatestRun({ routineId: job.id }), { timeout: 5000 })
      .toMatchObject({ status: 'failed', errorCode: 'DRAFT_LOCKED', error: 'Draft is locked' });
    const groups = await page.client.readErrorGroups!({ since: 0 });
    expect(groups.rows).toMatchObject([{ count: 1, message: expect.stringContaining('Draft is locked') }]);
    const errors = await page.client.readErrorOccurrences!({ since: 0, groupId: groups.rows[0]!.groupId });
    expect(errors.rows).toMatchObject([{ operation: 'scheduled_save', stack: expect.stringMatching(/failSave.*:\d+:/) }]);
    expect(JSON.stringify(errors)).not.toMatch(/fixtureonly|user@example.invalid|Unsent draft/);
  } finally {
    service?.stop({});
    page.close();
    await kernel.close();
    if (db.open) db.close();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 10000);
