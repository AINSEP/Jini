import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createObservabilityClient } from '@jini-ai/observability/client';
import { createHttpClient, createNodeGuardedHttpPorts, guardedFetch, type GuardedFetchOptions } from '@jini-ai/platform/http/guarded';
import { DEFAULT_RANGES } from '@jini-ai/observability/react';
import { AGENT_CRASH, AI_TRACE } from './fixtures/events.js';

const DAY = 86_400_000;
const RANGE = { since: 0 };
const BROWSER = ['page', 'window', 'browser'] as const;
type Status = 'works' | 'wrong' | 'empty' | 'cannot be tested here';
const statuses = new Map<string, Status>();
const children = new Set<ChildProcess>();
type Host = Awaited<ReturnType<typeof start>>;
let directory: string;
let live: Host;

/** Requests go through the guarded egress client, opened only for the fixture's own loopback origin. */
function guardedFixtureFetch(origin: string) {
  const client = createHttpClient({
    ...createNodeGuardedHttpPorts({}), userAgent: 'observability-fixture',
    policy: { allowedSchemes: ['http'], denyPrivateAddresses: true, devHostAllowlist: [], loopbackOriginAllowlist: [origin],
      maxRedirects: 0, connectTimeoutMs: 10_000, maxResponseBytes: 16_000_000, maxDecompressedBytes: 16_000_000 },
  });
  return (url: string, options: GuardedFetchOptions = {}) =>
    guardedFetch({ client, url, timeoutMs: 10_000 }, { ...options, signal: AbortSignal.timeout(10_000) });
}

async function start(version: string, mode: 'baseline' | 'live' | 'paused' | 'desktop') {
  const entry = fileURLToPath(new URL('./fixtures/server-fixture.ts', import.meta.url));
  const child = fork(entry, [directory, version, mode], {
    execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  children.add(child);
  let stderr = '';
  child.stderr!.setEncoding('utf8').on('data', (text: string) => { stderr += text; });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('exit', (code, signal) => { children.delete(child); resolve({ code, signal }); });
    child.once('error', reject);
  });
  const wait = AbortSignal.timeout(20_000);
  const { origin } = await Promise.race([
    once(child, 'message', { signal: wait }).then(([message]) => message as { origin: string }),
    exited.then(result => { throw new Error(`Observability fixture exited (${JSON.stringify(result)}): ${stderr}`); }),
  ]);
  const send = guardedFixtureFetch(origin);
  const request = async (path: string, data?: object): Promise<unknown> => {
    const response = await send(origin + path,
      data === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(data) });
    expect(response.status, path).toBe(200);
    return response.json();
  };
  const reader = createObservabilityClient({
    fetch: (url, init) => send(url, { ...init, method: init.method as 'GET' | 'POST',
      headers: { ...init.headers, ...(init.method === 'POST' ? { origin } : {}) } }),
    baseUrl: `${origin}/observability`,
  }, {
    clear: true, exportStatus: true, losses: true, saveBaseline: true,
  });
  const tool = async (name: string, input: object) => {
    const reply = once(child, 'message', { signal: AbortSignal.timeout(8000) });
    child.send({ name, input });
    const [message] = await reply;
    return message.result as unknown;
  };
  return { origin, send, request, reader, tool, stop: (signal: NodeJS.Signals) => { child.kill(signal); return exited; } };
}

function check(tab: string, assertion: () => Promise<void>, status: Status = 'works') {
  statuses.set(tab, 'cannot be tested here');
  it(tab, async () => {
    statuses.set(tab, 'wrong');
    await assertion();
    statuses.set(tab, status);
  }, 30_000);
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'observability-e2e-'));
  await build({ entryPoints: [fileURLToPath(new URL('./fixtures/browser-fixture.ts', import.meta.url))],
    bundle: true, platform: 'browser', format: 'esm', outfile: join(directory, 'browser.js') });
  const baseline = await start('1.0.0', 'baseline');
  expect(await baseline.stop('SIGTERM')).toEqual({ code: 0, signal: null });
  live = await start('2.0.0', 'live');
}, 30_000);

afterAll(async () => {
  try {
    await Promise.all([...children].map(async child => {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }));
    if (directory !== undefined) await rm(directory, { recursive: true, force: true });
  } finally {
    console.table([...statuses].map(([tab, status]) => ({ tab, status })));
  }
});

check('Pages', async () => {
  const executablePath = process.env.OBSERVABILITY_TEST_BROWSER;
  const browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
  try {
    const page = await browser.newPage();
    const failures: string[] = [];
    page.on('pageerror', error => failures.push(error.message));
    const response = await page.goto(`${live.origin}/fixture`);
    expect(response?.status()).toBe(200);
    await page.locator('#fail').click();
    await page.locator('#finish').click();
    await page.waitForSelector('body[data-dropped="0"]', { state: 'attached' });
    expect(failures).toEqual(['Fixture browser failure']);
  } finally {
    await browser.close();
  }
  const views = await live.reader.readPagePaints!(RANGE);
  expect(views.truncated).toBe(false);
  expect(views.rows.map(({ page, navigation }) => [page, navigation])).toEqual([['/fixture', 'first_load']]);
  const totals = await live.reader.readPagePaintTotals!(RANGE);
  expect(totals.truncated).toBe(false);
  expect(totals.rows.map(({ page, views: count }) => [page, count])).toEqual([['/fixture', views.rows.length]]);
  expect(views.pageTimingHistoryOnly).toBe(true);
  expect(totals.pageTimingHistoryOnly).toBe(true);
  expect(await live.reader.readPagePaintTotals!({ ...RANGE, appVersion: '1.0.0' })).toEqual({
    rows: [], truncated: false, pageTimingHistoryOnly: true,
  });
  const olderTimings = await live.reader.readTimings!({ ...RANGE, kinds: ['page'], appVersion: '1.0.0' });
  expect(olderTimings.rows.map(({ name, count, p95Ms }) => [name, count, p95Ms])).toEqual([['page.load', 1, 27]]);
});

check('Server / Requests', async () => {
  expect(await live.request('/query')).toEqual({ queried: 2 });
  expect(await live.request('/query')).toEqual({ queried: 2 });
  const result = await live.reader.readTimings!({ ...RANGE, kinds: ['http.request'] });
  expect(result.rows.map(({ name, count, failed }) => [name, count, failed])).toEqual([['GET /query', 2, 0]]);
  const examples = await live.reader.readExamples!({ ...RANGE, kind: 'http.request', name: 'GET /query' });
  expect(examples.map(({ outcome, attributes }) => [outcome, attributes?.['db.query_count']])).toEqual([['200', 2], ['200', 2]]);
  const [first, second] = examples;
  expect(first!.traceId).not.toBe(second!.traceId);
  for (const example of [first!, second!]) {
    const trace = await live.reader.readTraceSpans!({ traceId: example.traceId! });
    expect(trace.truncated).toBe(false);
    expect(trace.spans.map(({ kind }) => kind).sort()).toEqual(['db.query', 'db.query', 'http.request']);
  }
});

check('Database', async () => {
  const result = await live.reader.readTimings!({ ...RANGE, kinds: ['db.query'] });
  const rows = result.rows.toSorted((left, right) => left.name.localeCompare(right.name));
  expect(rows.map(({ name, count, failed }) => [name, count, failed])).toEqual([
    ['select fast', 2, 0], ['select slow', 2, 0],
  ]);
  expect(rows[0]!.maxMs).toBeLessThan(75);
  expect(rows[1]!.p50Ms).toBeGreaterThanOrEqual(70);
});

check('Outside services', async () => {
  expect(await live.request('/outside')).toEqual({ status: 200 });
  const result = await live.reader.readTimings!({ ...RANGE, kinds: ['http.outbound'] });
  expect(result.rows.map(({ name, count, failed }) => [name, count, failed])).toEqual([['GET [REDACTED:ipv4]', 1, 0]]);
});

check('Jobs', async () => {
  expect(await live.request('/jobs')).toEqual({ finished: 2 });
  const { rows } = await live.reader.readJobs!(RANGE);
  expect(rows.map(({ jobId, state, errorCode, attempt }) => [jobId, state, errorCode, attempt]).sort()).toEqual([
    ['failed', 'failed', 'index_failed', 1], ['succeeded', 'succeeded', null, 1],
  ]);
  const { succeeded, failed, queued, running, canceled, interrupted, stuck, truncated } = await live.reader.readJobTotals!(RANGE);
  expect({ succeeded, failed, queued, running, canceled, interrupted, stuck, truncated }).toEqual({
    succeeded: 1, failed: 1, queued: 0, running: 0, canceled: 0, interrupted: 0, stuck: 0, truncated: false,
  });
});

check('AI / Runs, Models, Tokens and Tools', async () => {
  expect(await live.request('/ai')).toEqual({ finished: true });
  const usage = { inputTokens: 29, outputTokens: 4, cacheReadTokens: 11, cacheWriteTokens: 0 };
  const runs = await live.reader.readAiRuns!(RANGE);
  expect(runs.rows).toMatchObject([{ traceId: AI_TRACE, runId: 'fixture-run', model: 'fixture-model', outcome: 'succeeded',
    usage, turns: 1, toolCalls: 1, toolErrors: 1 }]);
  const totals = await live.reader.readAiTotals!(RANGE);
  expect(totals.rows).toMatchObject([{ model: 'fixture-model', runs: 1, usage }]);
  const tools = await live.reader.readTimings!({ ...RANGE, kinds: ['tool_call'] });
  expect(tools.rows.map(({ name, count, failed }) => [name, count, failed])).toEqual([['inspect_status', 1, 1]]);
  const steps = await live.reader.readTraceSpans!({ traceId: AI_TRACE });
  expect(steps.spans.map(({ kind, name, failed }) => [kind, name, failed])).toEqual([
    ['turn', 'fixture-model', false], ['tool_call', 'inspect_status', true],
  ]);
  expect(steps.spans[1]!.reason).toBe('Fixture tool failure');
});

check('Errors / Browser, Server and Find by ID', async () => {
  const browserErrors = await live.reader.readErrorGroups!({ ...RANGE, origins: BROWSER });
  expect(browserErrors.rows.map(({ message, count, origin }) => [message, count, origin])).toEqual([
    ['Fixture browser failure', 1, 'browser'],
  ]);
  const serverErrors = await live.reader.readErrorGroups!({ ...RANGE, excludeOrigins: BROWSER });
  expect(serverErrors.rows.map(({ message, count }) => [message, count]).sort()).toEqual([
    ['Fixture job failure', 1], ['inspect_status: Fixture tool failure', 1],
  ]);
  const { rows } = await live.reader.readErrorOccurrences!({ ...RANGE, groupId: browserErrors.rows[0]!.groupId });
  expect(rows.map(({ message, attributes }) => [message, JSON.parse(attributes ?? '{}')['page.route']])).toEqual([['Fixture browser failure', '/fixture']]);
  expect(await live.reader.readError!({ errorId: rows[0]!.errorId })).toMatchObject({ outcome: 'found', row: rows[0] });
  expect(await live.reader.readError!({ errorId: 'ERR-1111-2222-3333-4444' })).toEqual({ outcome: 'unknown', row: null });
});

check('Overview / All time ranges', async () => {
  const now = Date.now();
  const expected = [
    ['1h', ['current']],
    ['24h', ['current', 'two-hours']],
    ['7d', ['current', 'two-days', 'two-hours']],
    ['30d', ['current', 'ten-days', 'two-days', 'two-hours']],
    ['all', ['current', 'forty-days', 'ten-days', 'two-days', 'two-hours']],
  ] as const;
  expect(DEFAULT_RANGES.map(({ id }) => id)).toEqual(expected.map(([id]) => id));
  for (const [id, names] of expected) {
    const range = DEFAULT_RANGES.find(candidate => candidate.id === id)!;
    const since = range.durationMs === null ? 0 : now - range.durationMs;
    const result = await live.reader.readTimings!({ since, kinds: ['fixture.range'] });
    expect(result.rows.map(({ name, count }) => [name, count]).sort(), id).toEqual(names.map(name => [name, 1]));
  }
  const loss = await live.reader.readLosses!();
  expect(loss.notSaved).toBe(0);
});

check('Compare releases', async () => {
  const versions = await live.reader.readVersions!(RANGE);
  expect(versions.rows).toEqual([{ appVersion: '2.0.0' }, { appVersion: '1.0.0' }]);
  for (const [releaseKind, baseline, candidate] of [
    ['version', '1.0.0', '2.0.0'], ['commit', 'fixture-a', 'fixture-b'],
  ] as const) {
    const compared = await live.reader.readVersionComparison!({ ...RANGE, releaseKind, baseline, candidate, minCount: 1 });
    const render = compared.slowdowns.filter(change => change.baseline.name === 'render');
    expect(render).toEqual([{
      baseline: { kind: 'fixture.release', name: 'render', count: 1, failed: 0, p95Ms: 10 },
      candidate: { kind: 'fixture.release', name: 'render', count: 1, failed: 0, p95Ms: 40 },
    }]);
  }
});

check('Assistant filters, row limits, time bounds and releases match HTTP', async () => {
  const sinceIso = new Date(0).toISOString();
  const until = Date.now();
  const untilIso = new Date(until).toISOString();
  const jobs = { appVersion: '2.0.0', states: ['failed'], limit: 1 } as const;
  const failed = await live.reader.readJobs!({ since: 0, until, ...jobs });
  expect(failed.rows).toMatchObject([{ state: 'failed', errorCode: 'index_failed' }]);
  expect(await live.tool('observability_read_jobs', { sinceIso, untilIso, ...jobs })).toEqual(failed);
  const totals = await live.reader.readJobTotals!({ since: 0, until });
  expect(await live.tool('observability_read_job_totals', { sinceIso, untilIso })).toEqual(totals);
  const filter = { kinds: ['fixture.range'], limit: 2, sort: 'lastSeen' } as const;
  const page = await live.reader.readTimings!({ since: 0, until, ...filter });
  expect(page.rows).toHaveLength(2);
  expect(page.truncated).toBe(true);
  expect(await live.tool('observability_read_timings', { sinceIso, untilIso, ...filter })).toEqual(page);
  const releases = { releaseKind: 'version', baseline: '1.0.0', candidate: '2.0.0', minCount: 1 } as const;
  expect(await live.tool('observability_compare_versions', { sinceIso, untilIso, ...releases }))
    .toEqual(await live.reader.readVersionComparison!({ since: 0, until, ...releases }));
});

check('Start-up', async () => {
  const steps = await live.reader.readStartupSteps!(RANGE);
  expect(steps.rows.map(({ step, name, outcome, role }) => [step, name, outcome, role])).toEqual([
    ['server', 'listen', 'ready', 'site-server'], ['server', 'listen', 'ready', 'site-server'],
  ]);
  const launches = await live.reader.readLaunches!(RANGE);
  expect(launches.launches.map(({ appVersion, status }) => [appVersion, status])).toEqual([
    ['2.0.0', 'running'], ['1.0.0', 'stopped'],
  ]);
});

check('Resources / Process samples', async () => {
  const query = { ...RANGE, until: Date.now(), appVersion: '2.0.0', roles: ['site-server'] } as const;
  const samples = await live.reader.readResourceSamples!({ ...query, limit: 10_000 });
  expect(samples.rows.length).toBeGreaterThan(0);
  expect(samples.rows.every(({ role, rss }) => role === 'site-server' && (rss ?? 0) > 0)).toBe(true);
  const series = await live.reader.readResourceSeries!({ ...query, bucketMs: 5_000 });
  expect(series.truncated).toBe(false);
  expect(series.rows.reduce((sum, row) => sum + row.samples, 0)).toBe(samples.rows.length);
  const growth = await live.reader.readProcessMemory!(query);
  expect(growth.rows.map(({ role, pid, samples: count }) => [role, pid, count])).toEqual([
    ['site-server', samples.rows[0]!.pid, samples.rows.length],
  ]);
  expect(await live.reader.readFreezes!(RANGE)).toEqual({ rows: [], truncated: false });
  expect(await live.reader.readWarnings!(RANGE)).toEqual({ rows: [], truncated: false });
});

check('Export / Status', async () => {
  expect(await live.reader.readExportStatus!()).toEqual([]);
}, 'empty');

check('Shared trace / Concurrent host modes', async () => {
  const desktop = await start('2.0.0', 'desktop');
  try {
    expect((await desktop.reader.readPagePaints!(RANGE)).rows.map(({ page }) => page)).toEqual(['/fixture']);
    expect(await desktop.request('/query')).toEqual({ queried: 2 });
    // Readers flush only their own process. Wait for the desktop writer's batch to reach SQLite.
    await expect.poll(async () => {
      const timings = await live.reader.readTimings!({ ...RANGE, kinds: ['http.request'] });
      return timings.rows.map(({ name, count }) => [name, count]);
    }, { interval: 100, timeout: 5_000 }).toEqual([['GET /query', 3]]);
  } finally {
    expect(await desktop.stop('SIGTERM')).toEqual({ code: 0, signal: null });
  }
});

check('Errors / Agent crash and SIGKILL recovery', async () => {
  expect(await live.request('/agent')).toEqual({ crashed: true });
  const agent = await live.reader.readCrashes!({ ...RANGE, roles: ['cli-child'] });
  expect(agent.rows.map(({ crashId, role, reason, exitCode }) => [crashId, role, reason, exitCode])).toEqual([
    [AGENT_CRASH, 'cli-child', 'nonzero_exit', 1],
  ]);
  const liveLaunch = (await live.reader.readLaunches!(RANGE)).launches.find(launch => launch.status === 'running')!;
  expect(await live.stop('SIGKILL')).toEqual({ code: null, signal: 'SIGKILL' });
  live = await start('2.0.0', 'paused');
  const crashed = await live.reader.readCrashes!({ ...RANGE, roles: ['site-server'] });
  expect(crashed.rows.map(({ reason, launchId, appVersion }) => [reason, launchId, appVersion])).toEqual([
    ['ended_unexpectedly', liveLaunch.launchId, '2.0.0'],
  ]);
  expect((await live.reader.readErrorGroups!({ ...RANGE, origins: BROWSER })).rows.map(({ message }) => message))
    .toEqual(['Fixture browser failure']);
});

check('Product usage / On, Off and retained history', async () => {
  const usage = await live.reader.readProductUsage!(RANGE);
  expect(usage.recording).toBe(false);
  expect(await live.request('/health')).toEqual({ recording: true });
  expect(usage.rows.map(({ name, count, sampled }) => [name, count, sampled])).toEqual([['page_view', 1, false]]);
  const paint = { page: '/paused', navigation: 'in_app', firstContentMs: null, largestContentMs: null,
    firstByteMs: null, interactionDelayMs: null, layoutShift: null };
  const response = await live.send(`${live.origin}/observability/browser`, {
    method: 'POST', headers: { origin: live.origin, 'content-type': 'application/json' },
    body: JSON.stringify([{ type: 'page_paint', paint }]),
  });
  expect(await response.json()).toEqual({ accepted: 1, receipts: [] });
  expect(await live.reader.readProductUsage!(RANGE)).toEqual(usage);
  expect(await live.stop('SIGTERM')).toEqual({ code: 0, signal: null });
  live = await start('2.0.0', 'live');
  expect(await live.reader.readProductUsage!(RANGE)).toEqual({ ...usage, recording: true });
});

check('Retention / Host settings save and cleanup', async () => {
  expect(await live.request('/settings/retention')).toBeNull();
  expect(await live.request('/settings/retention', { maxAgeMs: 3 * DAY })).toEqual({ maxAgeMs: 3 * DAY });
  expect(await live.stop('SIGTERM')).toEqual({ code: 0, signal: null });
  live = await start('2.0.0', 'live');
  expect(await live.request('/settings/retention')).toEqual({ maxAgeMs: 3 * DAY });
  const kept = await live.reader.readTimings!({ ...RANGE, kinds: ['fixture.range'] });
  expect(kept.rows.map(({ name }) => name).sort()).toEqual(['current', 'two-days', 'two-hours']);
  expect((await live.reader.clearTrace!()).removed).toBeGreaterThan(0);
  expect(await live.reader.readPagePaintTotals!(RANGE)).toEqual({ rows: [], truncated: false });
  expect(await live.reader.readProductUsage!(RANGE)).toEqual({ rows: [], truncated: false, recording: true });
  expect(await live.stop('SIGTERM')).toEqual({ code: 0, signal: null });
});

statuses.set('Host-only server logs, missing tools and saved reports other than error IDs', 'cannot be tested here');

check('A single distinct failure survives a burst of 500 browser errors', async () => {
  const host = await start('2.0.0', 'paused');
  const executablePath = process.env.OBSERVABILITY_TEST_BROWSER;
  const browser = await chromium.launch({ args: ['--mute-audio'], ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
  try {
    const page = await browser.newPage();
    await page.goto(host.origin + '/fixture');
    await page.evaluate(() => window.dispatchEvent(new Event('burst')));
    await page.waitForSelector('body[data-burst]', { state: 'attached' });
    const lost = Number(await page.locator('body').getAttribute('data-burst'));
    const groups = await host.reader.readErrorGroups!({ since: 0, origins: BROWSER });
    expect(groups.rows.map(row => [row.message, row.count]).sort()).toEqual([
      ['One invoice could not be saved', 1], ['Refresh failed', 500 - lost],
    ]);
  } finally {
    await browser.close();
    await host.stop('SIGTERM');
  }
});

check('Failed browser work survives a full queue of routine events', async () => {
  const host = await start('2.0.0', 'paused');
  const executablePath = process.env.OBSERVABILITY_TEST_BROWSER;
  const browser = await chromium.launch({ args: ['--mute-audio'], ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
  try {
    const page = await browser.newPage();
    await page.goto(host.origin + '/fixture');
    await page.evaluate(() => window.dispatchEvent(new Event('pressure')));
    await page.waitForSelector('body[data-pressure]', { state: 'attached' });
    expect(Number(await page.locator('body').getAttribute('data-pressure'))).toBeGreaterThan(0);
    const kinds = ['agent.run', 'db.query', 'http.outbound', 'http.request'];
    const timings = await host.reader.readTimings!({ since: 0, kinds });
    expect(timings.rows.map(row => [row.kind, row.failed]).sort()).toEqual(kinds.map(kind => [kind, 1]));
  } finally {
    await browser.close();
    await host.stop('SIGTERM');
  }
});

check('One window error reaches a shared port once during a frame handoff', async () => {
  const host = await start('2.0.0', 'paused');
  const executablePath = process.env.OBSERVABILITY_TEST_BROWSER;
  const browser = await chromium.launch({ args: ['--mute-audio'], ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
  try {
    const page = await browser.newPage();
    const messages: string[] = [];
    page.on('pageerror', error => messages.push(error.message));
    await page.goto(host.origin + '/fixture');
    await page.evaluate(() => window.dispatchEvent(new Event('handoff')));
    await page.waitForSelector('body[data-handoff]', { state: 'attached' });
    expect(messages).toEqual(['Frame could not load']);
    const groups = await host.reader.readErrorGroups!({ since: 0, origins: BROWSER });
    const group = groups.rows.find(row => row.message === messages[0])!;
    expect(group.count).toBe(1);
    const errors = await host.reader.readErrorOccurrences!({ since: 0, groupId: group.groupId });
    expect(errors.rows).toMatchObject([{ stack: expect.stringMatching(/failHandoff.*browser.js:\d+/) }]);
  } finally {
    await browser.close();
    await host.stop('SIGTERM');
  }
});

check('Assistant clear removes the same rows from the data routes after restart', async () => {
  const host = await start('2.0.0', 'paused');
  try {
    await host.request('/jobs');
    expect((await host.reader.readJobs!(RANGE)).rows).toHaveLength(2);
    expect(await host.tool('observability_clear_trace', {})).toMatchObject({ removed: expect.any(Number) });
    expect((await host.reader.readJobs!(RANGE)).rows).toEqual([]);
  } finally {
    await host.stop('SIGTERM');
  }
  const reopened = await start('2.0.0', 'paused');
  try {
    expect(await reopened.tool('observability_read_jobs', { sinceIso: new Date(0).toISOString() }))
      .toEqual({ rows: [], truncated: false });
    expect((await reopened.reader.readErrorGroups!(RANGE)).rows).toEqual([]);
  } finally {
    await reopened.stop('SIGTERM');
  }
});

check('A failed page load explains the failure and links the original query', async () => {
  const host = await start('2.0.0', 'paused');
  const executablePath = process.env.OBSERVABILITY_TEST_BROWSER;
  const browser = await chromium.launch({ args: ['--mute-audio'], ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
  try {
    const page = await browser.newPage();
    const response = await page.goto(host.origin + '/invoice');
    expect(response?.status()).toBe(503);
    expect(await page.locator('body').innerText()).toBe('Invoice data unavailable. Try again later.');
    const groups = await host.reader.readErrorGroups!(RANGE);
    expect(groups.rows).toMatchObject([{ count: 1, message: 'Invoice data unavailable' }]);
    const errors = await host.reader.readErrorOccurrences!({ ...RANGE, groupId: groups.rows[0]!.groupId });
    expect(errors.rows).toHaveLength(1);
    const incident = errors.rows[0]!;
    expect(incident.stack).toContain('no such table: invoices');
    expect(incident.stack).toMatch(/loadInvoice.*server-fixture.ts:\d+/);
    const trace = await host.reader.readTraceSpans!({ traceId: incident.traceId! });
    expect(trace.spans.map(span => [span.kind, span.failed]).sort()).toEqual([['db.query', true], ['http.request', true]]);
  } finally {
    await browser.close();
    await host.stop('SIGTERM');
  }
});
