// @vitest-environment jsdom
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ToolExecutionContext } from '@jini-ai/core';
import type { ObservabilityRoute, RecordKind } from '@jini-ai/core/contracts/observability-module';
import { defineRecordKind } from '@jini-ai/observability';
import { createObservabilityClient, ObservabilityPage } from '@jini-ai/observability/react';
import { setupObservability } from '@jini-ai/observability/server';
import { buildObservabilityRegistrations } from '@jini-ai/observability/tool-registrations';
import { expect, it, vi } from 'vitest';
import { openDefaultLocalTrace } from '../default.js';
import { openSqliteTraceDatabase, openSqliteTraceReadConnection } from '../load.js';

const SECRET = 'fixture-exact-value';
const TEST_ID = '12'.repeat(16);
const parcel = defineRecordKind({
  name: 'parcelCheck',
  title: 'Parcel checks',
  fields: {
    parcel: { type: 'id' },
    result: { type: 'oneOf', values: ['accepted', 'rejected'] },
    weight: { type: 'number', unit: 'kg' },
    reason: { type: 'shortText' },
  },
  latestBy: 'parcel',
  failedWhen: { field: 'result', equals: 'rejected' },
});

function host(
  dataDir: string, routes: Map<string, ObservabilityRoute>, kinds: readonly RecordKind[] = [parcel],
  onFailure?: (failure: { error: Error }) => void,
) {
  return setupObservability({
    appName: 'fixture', dataDir,
    host: { mount: route => { routes.set(route.path, route); } },
    authorize: ({ request }) => request.headers.get('x-fixture-access') === 'allow',
    openStore: (input, options) => openDefaultLocalTrace(input, {
      ...options, open: openSqliteTraceDatabase, openReader: openSqliteTraceReadConnection,
    }),
  }, { sampling: false, freezes: false, warnings: false,
    store: { appVersion: '1', recordKinds: kinds, exactSecrets: [SECRET], ...(onFailure && { onFailure }) },
  });
}

function browser(routes: Map<string, ObservabilityRoute>) {
  return createObservabilityClient({
    baseUrl: 'http://fixture.test',
    fetch: (url, init) => routes.get(new URL(url).pathname)!.handler({
      request: new Request(url, { ...init, headers: { ...init.headers, 'x-fixture-access': 'allow' } }), params: {},
    }),
  }, { clear: true });
}

function toolContext(input: unknown): ToolExecutionContext {
  return { executionId: 'fixture', principal: { id: 'operator' }, run: { id: 'run' }, input, signal: new AbortController().signal };
}

async function recorded(server: Awaited<ReturnType<typeof host>>) {
  const request = server.recorder.observability.trackRequest({ method: 'GET', path: '/fixture' }, {
    testRunName: 'parcel_check', traceparent: `00-${TEST_ID}-${'34'.repeat(8)}-01`,
  });
  request.end({ statusCode: 200, routePattern: '/fixture' });
  server.recorder.observability.reportError({ error: new Error('fixture failure'), context: { operation: 'fixture.verify' } });
  await server.record!(parcel.name, {
    fields: { parcel: 'parcel-1', result: 'accepted', weight: 1 }, testRunId: TEST_ID, outcome: 'succeeded',
  });
  await server.record!(parcel.name, {
    fields: { parcel: 'parcel-1', result: 'rejected', weight: 2, reason: `Check failed for ${SECRET}` },
    testRunId: TEST_ID, outcome: 'failed',
  });
  await expect(server.record!(parcel.name, { fields: { weight: 'invalid' } })).rejects.toThrow('invalid field value');
}

async function checkScreen(routes: Map<string, ObservabilityRoute>) {
  const data = browser(routes);
  render(createElement(ObservabilityPage, { data }));
  // The default client lists no reads, and the tab still arrives with the declared kind.
  fireEvent.click(await screen.findByRole('tab', { name: 'Records' }));
  expect(await screen.findByRole('option', { name: 'Parcel checks' })).toBeDefined();
  const failed = await screen.findByText(/· Failed$/);
  fireEvent.click(failed);
  expect(screen.getByText('Untrusted text')).toBeDefined();
  expect(screen.getByText(/Check failed for \[REDACTED:/)).toBeDefined();
  expect(screen.queryByText(new RegExp(SECRET))).toBeNull();
  expect(screen.getByText(/Dropped records · invalid field value · 1/)).toBeDefined();
  cleanup();
  const denied = await routes.get('/records')!.handler({ request: new Request('http://fixture.test/records?kind=parcelCheck'), params: {} });
  expect(denied.status).toBe(403);
}

async function checkTools(server: Awaited<ReturnType<typeof host>>) {
  const permission: string[] = [];
  const tools = buildObservabilityRegistrations({
    workspaceId: 'fixture', traceTimings: server.reader,
    authorize: async input => { permission.push(input.permission); return { allowed: true, reason: 'matched' }; },
  });
  const list = tools.find(tool => tool.descriptor.id === 'observability_list_record_kinds')!;
  const read = tools.find(tool => tool.descriptor.id === 'observability_read_records')!;
  await expect(list.handler(toolContext({}))).resolves.toMatchObject({ kinds: [{
    declaration: parcel, dropped: { 'invalid field value': 1 },
  }] });
  const answer = await read.handler(toolContext({ kind: parcel.name, latest: true }));
  expect(answer).toMatchObject({
    evidenceTrust: expect.stringContaining('untrusted recorded data'),
    rows: [{ kind: parcel.name, failed: true, fields: { parcel: 'parcel-1', result: 'rejected', weight: 2 } }],
    truncated: false,
  });
  expect(JSON.stringify(answer)).toContain('[REDACTED:');
  expect(JSON.stringify(answer)).not.toContain(SECRET);
  expect(permission).toEqual(['system.read', 'system.read']);
}

async function fillCustomRecords(server: Awaited<ReturnType<typeof host>>) {
  const at = Date.now() - 100;
  for (let index = 0; index < 32; index += 1) {
    await server.record!(parcel.name, {
      at: at + index, fields: { parcel: `pressure-${index}`, result: 'rejected', reason: 'late '.repeat(50) },
    });
  }
}

async function checkTightBudget(dataDir: string, routes: Map<string, ObservabilityRoute>) {
  const trace = await host(dataDir, routes);
  try {
    expect(trace.recorder.aiTraceSink.capture).toBe('metadata');
    expect(trace.settings.read().captureUntil).toBe(0);
    const records = await trace.reader.readRecords!({ kind: parcel.name, since: 0 });
    const ids = records.rows.map(row => row.fields.parcel);
    expect(ids).toContain('pressure-31');
    expect(ids).not.toContain('pressure-0');
    const errors = await trace.reader.readErrorGroups!({ since: 0 });
    expect(errors.rows).toHaveLength(1);
    expect(errors.rows[0]?.message).toBe('fixture failure');
    const cleared = await browser(routes).clearTrace!();
    expect(cleared.removed).toBeGreaterThan(0);
    await expect(trace.reader.readErrorGroups!({ since: 0 })).resolves.toMatchObject({ rows: [] });
    await expect(trace.reader.readRecords!({ kind: parcel.name, since: 0 })).resolves.toMatchObject({ rows: [] });
  } finally {
    await trace.close();
  }
}

it('shows a new declaration on screen and through tools, masks secrets, and frees custom space before errors', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'declared-records-'));
  const routes = new Map<string, ObservabilityRoute>();
  try {
    const server = await host(folder, routes);
    try {
      expect(server.recorder.aiTraceSink.capture).toBe('metadata');
      await recorded(server);
      await checkScreen(routes);
      await checkTools(server);
      const evidence = await server.reader.readTestRun!({ testRunId: TEST_ID });
      expect(evidence.records.filter(row => row.kind === 'record').map(row => row.failed)).toEqual([false, true]);
      await fillCustomRecords(server);
      server.settings.change({ maxBytes: 16 * 1024 });
      server.settings.captureTemporarily();
      expect(server.recorder.aiTraceSink.capture).toBe('full');
    } finally {
      await server.close();
    }
    // Move only the clock used for capture and retention. The real SQLite and timers still run.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60 * 1000);
    try {
      await checkTightBudget(folder, routes);
    } finally {
      clock.mockRestore();
    }
  } finally {
    cleanup();
    rmSync(folder, { recursive: true, force: true });
  }
});

it('applies a size limit lowered while running without one write deleting the whole excess', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'declared-records-limit-'));
  // Only timers are faked, so the hourly maintenance pass can be reached. SQLite and its yields stay real.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const server = await host(folder, new Map());
    let file: DatabaseSync | undefined;
    try {
      const start = Date.now() - 1_000;
      const record = (index: number) => server.record!(parcel.name, {
        at: start + index, fields: { parcel: `pressure-${index}`, result: 'rejected', reason: 'late '.repeat(99) },
      });
      // Reading writes what is still queued.
      const newest = () => server.reader.readRecords!({ kind: parcel.name, since: 0 });
      for (let index = 0; index < 400; index += 1) await record(index);
      await newest();
      file = new DatabaseSync(join(folder, 'traces', 'fixture.sqlite'), { readOnly: true });
      const stored = () => file!.prepare('SELECT count(*) AS count, sum(bytes) AS bytes FROM trace_extra_records')
        .get() as { count: number; bytes: number };
      expect(stored().count).toBe(400);
      const kindCap = Math.floor(1024 * 1024 * 0.2);
      expect(stored().bytes).toBeGreaterThan(kindCap + 100 * 1024);
      server.settings.change({ maxBytes: 1024 * 1024 });
      await record(400);
      await newest();
      // The write made room for its own row and left the rest to maintenance.
      expect(stored().count).toBeGreaterThanOrEqual(399);
      expect(stored().bytes).toBeGreaterThan(kindCap + 100 * 1024);
      await vi.advanceTimersByTimeAsync(60 * 60 * 1_000);
      await vi.waitFor(() => expect(stored().bytes).toBeLessThanOrEqual(kindCap), { timeout: 10_000 });
      expect((await newest()).rows[0]?.fields.parcel).toBe('pressure-400');
      // The newest rows stay: maintenance removes no more than the cap needs.
      expect(stored().bytes).toBeGreaterThan(kindCap - 2 * 1024);
    } finally {
      file?.close();
      await server.close();
    }
  } finally {
    vi.useRealTimers();
    rmSync(folder, { recursive: true, force: true });
  }
});

/** What a later build of the same app declares: one more field and one more choice. */
const grown = defineRecordKind({
  ...parcel,
  fields: { ...parcel.fields, depot: { type: 'label' }, result: { type: 'oneOf', values: ['accepted', 'rejected', 'held'] } },
});

it('keeps recording after a rollback to a build that declares fewer fields and choices', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'declared-records-rollback-'));
  try {
    const later = await host(folder, new Map(), [grown]);
    try {
      await later.record!(grown.name, { at: Date.now() - 2, fields: { parcel: 'parcel-1', result: 'held', depot: 'north' } });
    } finally {
      await later.close();
    }
    const failures: string[] = [];
    const earlier = await host(folder, new Map(), [parcel], ({ error }) => { failures.push(error.message); });
    try {
      await earlier.record!(parcel.name, { fields: { parcel: 'parcel-2', result: 'accepted' } });
      expect((await earlier.reader.readRecords!({ kind: parcel.name, since: 0 })).rows.map(row => row.fields)).toEqual([
        { parcel: 'parcel-2', result: 'accepted' }, { parcel: 'parcel-1', result: 'held', depot: 'north' },
      ]);
      expect((await earlier.reader.readRecordKinds!()).kinds.map(kind => kind.declaration)).toEqual([grown]);
      expect(failures).toEqual([]);
    } finally {
      await earlier.close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it('stops only the kind whose stored meaning changed, and reports it', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'declared-records-conflict-'));
  const seal = defineRecordKind({ name: 'sealCheck', title: 'Seal checks', fields: { intact: { type: 'boolean' } } });
  const grams = defineRecordKind({ ...parcel, fields: { ...parcel.fields, weight: { type: 'number', unit: 'g' } } });
  try {
    const first = await host(folder, new Map());
    try {
      await first.record!(parcel.name, { fields: { parcel: 'parcel-1', result: 'accepted', weight: 1 } });
    } finally {
      await first.close();
    }
    const failures: string[] = [];
    const changed = await host(folder, new Map(), [grams, seal], ({ error }) => { failures.push(error.message); });
    try {
      await expect(changed.record!(grams.name, { fields: { parcel: 'parcel-2', result: 'accepted', weight: 900 } }))
        .rejects.toThrow('conflicting declaration');
      await changed.record!(seal.name, { fields: { intact: true } });
      expect((await changed.reader.readRecords!({ kind: seal.name, since: 0 })).rows).toHaveLength(1);
      // The earlier row and the unit it was measured in are untouched.
      expect((await changed.reader.readRecords!({ kind: parcel.name, since: 0 })).rows.map(row => row.fields))
        .toEqual([{ parcel: 'parcel-1', result: 'accepted', weight: 1 }]);
      expect((await changed.reader.readRecordKinds!()).kinds).toEqual([
        { declaration: parcel, dropped: { 'conflicting declaration': 1 } }, { declaration: seal, dropped: {} },
      ]);
      expect(failures).toEqual(['Record kind parcelCheck changed the unit of field weight. Its records are not saved.']);
    } finally {
      await changed.close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
