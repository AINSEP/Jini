// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest';
import { createObservabilityClient } from '../../client/index.js';
import type { ObservabilityExportSettings, ObservabilityToolGap, RunawaySettings } from '@jini-ai/core/contracts/observability-module';
import { useState } from 'react';
import { ObservabilityPage } from '../index.js';

afterEach(cleanup);

const answer = <Row,>(rows: readonly Row[]) => async () => ({ rows, truncated: false });
const usage = { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null };
const totals = (model: string, runs: number) => ({
  agentId: 'agent', provider: null, model, runs, failedRuns: 0, usage, retries: null,
  firstReplySamples: runs, waitedSamples: runs,
  firstReplyP50Ms: 100, firstReplyP95Ms: 200, waitedP50Ms: 300, waitedP95Ms: 400,
});
const names = (container: HTMLElement) => [...container.querySelectorAll('.jini-obs-name > span')].map(node => node.textContent);
const tab = (name: string) => screen.queryByRole('tab', { name });

describe('ObservabilityPage', () => {
  it('leaves out a tab and a second-row entry whose read is absent', async () => {
    render(<ObservabilityPage data={{ readErrorGroups: answer([]) }} />);
    expect(tab('AI')).toBeNull();
    expect(tab('Errors')).not.toBeNull();
    expect(tab('Server')).not.toBeNull();
    expect(tab('Crashes')).toBeNull();
    expect(await screen.findByText('No browser errors in this time range.')).toBeDefined();
  });

  it('shows the buttons a host passes beside Refresh', async () => {
    render(<ObservabilityPage data={{ readErrorGroups: answer([]) }} actions={<button type="button">Run self-test</button>} />);
    await screen.findByText('No browser errors in this time range.');
    const own = screen.getByRole('button', { name: 'Run self-test' });
    expect(own.previousElementSibling).toBe(screen.getByRole('button', { name: 'Refresh' }));
  });

  it('shows local product counts through the observability client', async () => {
    const rows = [{ name: 'panel_opened', count: 7, firstSeenAt: 1_000, lastSeenAt: 2_000, sampled: false }];
    const fetch = vi.fn(async () => Response.json({ rows, truncated: false, recording: true }));
    const data = createObservabilityClient({ fetch, baseUrl: '/observability' }, { reads: ['readProductUsage'] });
    render(<ObservabilityPage data={data} defaultRange="all" />);
    expect(tab('Product usage')).not.toBeNull();
    expect(await screen.findByText('panel_opened')).toBeDefined();
    expect(screen.getByText('7')).toBeDefined();
    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/^\/observability\/product-usage\?since=/), expect.any(Object));
  });

  it('keeps the event count beside its name on a narrow screen', async () => {
    const rows = [{ name: 'panel_opened', count: 7, firstSeenAt: 1_000, lastSeenAt: 2_000, sampled: false }];
    render(<ObservabilityPage data={{ readProductUsage: answer(rows) }} />);
    await screen.findByText('panel_opened');
    // The stylesheet drops this class's columns into the opened row when the table is narrow.
    const dropped = (cell: Element | null) => cell!.classList.contains('jini-obs-extra');
    const headings = screen.getAllByRole('columnheader').map(heading => [heading.textContent!.replace(/[^A-Za-z ]/g, '').trim(), dropped(heading)]);
    expect(headings).toEqual([['Event', false], ['Count', false], ['First seen', true], ['Last seen', true]]);
    expect(dropped(screen.getByText('7').closest('td'))).toBe(false);
  });

  it('describes a built-in tab without changing its label', async () => {
    const description = 'Investigate recorded errors and crashes.';
    const translate = (key: string) => key === description ? 'Inspect saved failures.' : key;
    render(<ObservabilityPage data={{ readErrorGroups: answer([]) }} slots={{ translate }} />);
    const errors = screen.getByRole('tab', { name: 'Errors', description: 'Inspect saved failures.' });
    expect(errors.getAttribute('title')).toBe('Inspect saved failures.');
    await screen.findByText('No browser errors in this time range.');
  });

  it('keeps the tab the host names and reports the one asked for', () => {
    const onTabChange = vi.fn();
    render(<ObservabilityPage data={{ readAiTotals: answer([]), readErrorGroups: answer([]) }} activeTab="errors/server" onTabChange={onTabChange} />);
    fireEvent.click(tab('AI')!);
    expect(onTabChange).toHaveBeenCalledWith('ai');
    expect(tab('Errors')!.getAttribute('aria-selected')).toBe('true');
    expect(tab('Server')!.getAttribute('aria-selected')).toBe('true');
  });

  it('moves to the next tab with the arrow key', () => {
    render(<ObservabilityPage data={{ readAiTotals: answer([]), readErrorGroups: answer([]) }} />);
    fireEvent.keyDown(tab('AI')!, { key: 'ArrowRight' });
    expect(tab('Errors')!.getAttribute('aria-selected')).toBe('true');
  });

  it('moves through the second row with the arrow keys, each row keeping its own selected tab', () => {
    render(<ObservabilityPage data={{ readErrorGroups: answer([]) }} defaultTab="errors/browser" />);
    fireEvent.keyDown(tab('Browser')!, { key: 'ArrowRight' });
    expect(tab('Server')!.getAttribute('aria-selected')).toBe('true');
    expect(tab('Browser')!.getAttribute('aria-selected')).toBe('false');
    expect(tab('Errors')!.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tab('Server'));
  });

  it('orders by the column pressed, then the other way round', async () => {
    const { container } = render(<ObservabilityPage data={{ readAiTotals: answer([totals('few', 30), totals('many', 500)]) }} />);
    const heading = await screen.findByRole('button', { name: 'Runs' });
    expect(names(container)).toEqual(['few', 'many']);
    fireEvent.click(heading);
    expect(names(container)).toEqual(['many', 'few']);
    fireEvent.click(heading);
    expect(names(container)).toEqual(['few', 'many']);
  });

  it('shows known AI costs only when the reader supplies them', async () => {
    const { rerender } = render(<ObservabilityPage locale="en-US" data={{ readAiTotals: answer([totals('model', 30)]) }} />);
    await screen.findByText('model');
    expect(screen.queryByRole('button', { name: 'Known cost' })).toBeNull();
    rerender(<ObservabilityPage key="costs" locale="en-US"
      data={{ readAiTotals: answer([{ ...totals('model', 30), costUsd: 0.0123 }]) }} />);
    expect(await screen.findByRole('button', { name: 'Known cost' })).toBeDefined();
    expect(screen.getByText('$0.0123')).toBeDefined();
  });

  it('gives no slow-end figure for fewer than 20 runs', async () => {
    render(<ObservabilityPage data={{ readAiTotals: answer([totals('rare', 19)]) }} />);
    // A dash that says why, in both the first-reply and the wait columns.
    const dashes = await screen.findAllByLabelText('At least 20 samples are needed.');
    expect(dashes.map(dash => dash.textContent)).toEqual(['\u2014', '\u2014']);
    expect(screen.queryByText('200')).toBeNull();
    expect(screen.queryByText('400')).toBeNull();
  });

  it('shows a failed request with its text, code and error id, and asks again on Retry', async () => {
    const body = { error: { code: 'observability_read_failed', message: 'The store could not be read.', requestId: 'req-1' } };
    const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status: 500 }));
    render(<ObservabilityPage data={createObservabilityClient({ fetch, baseUrl: '/observability' }, { reads: ['readCrashes'] })} />);
    await screen.findByRole('alert');
    expect(screen.getByText('The store could not be read.')).toBeDefined();
    expect(screen.getByText('observability_read_failed')).toBeDefined();
    expect(screen.getByText('req-1')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });

  it('keeps the focus on Retry while reading, and inside the panel once the read works', async () => {
    let settle = { fail: () => {}, work: () => {} };
    const readCrashes = vi.fn(() => new Promise<{ rows: never[]; truncated: false }>((resolve, reject) => {
      settle = { fail: () => reject(new Error('Down.')), work: () => resolve({ rows: [], truncated: false }) };
    }));
    render(<ObservabilityPage data={{ readCrashes }} />);
    await act(async () => settle.fail());
    const retry = screen.getByRole('button', { name: 'Retry' });
    retry.focus();
    fireEvent.click(retry);
    expect(document.activeElement).toBe(retry);
    expect(retry.textContent).toBe('Reading…');
    expect(retry.getAttribute('aria-disabled')).toBe('true');
    await act(async () => settle.fail());
    expect(document.activeElement).toBe(retry);
    expect(retry.textContent).toBe('Retry');
    fireEvent.click(retry);
    await act(async () => settle.work());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('tabpanel').contains(document.activeElement)).toBe(true);
  });

  it('asks every failed block again after one Retry', async () => {
    let up = false;
    const read = async () => {
      if (!up) throw new Error('Down.');
      return { rows: [], truncated: false };
    };
    render(<ObservabilityPage data={{ readErrorGroups: read, readAiTotals: read }} />);
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(1));
    up = true;
    fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0]!);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('orders models by the slow first reply until another column is picked', async () => {
    const rows = [totals('quick', 30), { ...totals('slow', 30), firstReplyP95Ms: 900 }];
    const { container } = render(<ObservabilityPage data={{ readAiTotals: answer(rows) }} />);
    const heading = await screen.findByRole('columnheader', { name: /First text, slow/ });
    expect(heading.getAttribute('aria-sort')).toBe('descending');
    expect(names(container)).toEqual(['slow', 'quick']);
  });

  it('shows the typical and slow time of one measure in one unit', async () => {
    const row = { ...totals('model', 30), firstReplyP50Ms: 240, firstReplyP95Ms: 4_400 };
    render(<ObservabilityPage data={{ readAiTotals: answer([row]) }} locale="en" />);
    expect(await screen.findByText('4,400')).toBeDefined();
    expect(screen.queryByText('4.4')).toBeNull();
  });

  it('keeps the same row open when the rows are ordered again', async () => {
    const { container } = render(<ObservabilityPage data={{ readAiTotals: answer([totals('few', 30), totals('many', 500)]) }} />);
    const [openFew] = await screen.findAllByRole('button', { name: 'Show all figures' });
    fireEvent.click(openFew!);
    fireEvent.click(screen.getByRole('button', { name: 'Runs' }));
    expect(names(container)).toEqual(['many', 'few']);
    const above = container.querySelector('.jini-obs-detail')!.previousElementSibling!;
    expect(above.querySelector('.jini-obs-name > span')!.textContent).toBe('few');
  });

  it('asks for the server errors by leaving out the browser origins', async () => {
    const group = {
      groupId: 'g1', groupedBy: 'operation', origin: null, type: 'Error', code: null, location: null, message: 'no origin',
      count: 1, firstSeenAt: 1_000, lastSeenAt: 1_000, lastTraceId: null, versions: [],
    } as const;
    const readErrorGroups = vi.fn(answer([group]));
    render(<ObservabilityPage data={{ readErrorGroups }} activeTab="errors/server" />);
    expect(await screen.findByText('Error: no origin')).toBeDefined();
    expect(readErrorGroups).toHaveBeenCalledWith(expect.objectContaining({ excludeOrigins: ['page', 'window', 'browser'] }));
  });

  it('asks for errors recorded with a browser origin on the Browser tab', async () => {
    const readErrorGroups = vi.fn(answer([]));
    render(<ObservabilityPage data={{ readErrorGroups }} activeTab="errors/browser" />);
    await screen.findByText('No browser errors in this time range.');
    expect(readErrorGroups).toHaveBeenCalledWith(expect.objectContaining({ origins: ['page', 'window', 'browser'] }));
  });

  it('refuses an answer without the key it is read from', async () => {
    const data = createObservabilityClient({ fetch: async () => new Response('{}'), baseUrl: '/observability' });
    await expect(data.readExamples!({ kind: 'tool_call', name: 'search' }))
      .rejects.toMatchObject({ code: 'observability_bad_response', message: expect.stringContaining('"examples"') });
  });

  it('shows a panel the host adds', () => {
    const addedPanels = [{ tab: 'errors', id: 'mine', title: 'Mine', Panel: () => <p>Host content</p> }];
    render(<ObservabilityPage data={{ readCrashes: answer([]) }} addedPanels={addedPanels} />);
    fireEvent.click(tab('Mine')!);
    expect(screen.getByText('Host content')).toBeDefined();
  });

  it('lists warnings and counts the ones still going on in a card', async () => {
    const warning = {
      role: 'daemon', cause: 'repeat' as const, callKind: 'tool_call' as const, name: 'search', at: 2, state: 'ongoing' as const,
      interrupted: false, since: 1, value: 4, limit: 1, memoryValue: null,
    };
    const data = { readWarnings: answer([warning]), readLosses: async () => ({ notSaved: 0, note: '' }) };
    render(<ObservabilityPage data={data} locale="en-US" />);
    expect(await screen.findByText('Work that does not stop. See Resources.')).toBeDefined();
    fireEvent.click(tab('Resources')!);
    expect(await screen.findByText('Repeats without stopping: search')).toBeDefined();
    expect(screen.getByText('4 calls a second')).toBeDefined();
    expect(screen.getByText('daemon')).toBeDefined();
  });

  it('says which memory a warning is about', async () => {
    const warning = {
      role: 'daemon', cause: 'memory' as const, callKind: null, name: null, at: 2, state: 'ongoing' as const,
      interrupted: false, since: 1, value: 450_000_000, limit: 300_000_000, memoryValue: 'heap_added' as const,
    };
    const data = { readWarnings: answer([warning]), readLosses: async () => ({ notSaved: 0, note: '' }) };
    render(<ObservabilityPage data={data} locale="en-US" />);
    await screen.findByText('Work that does not stop. See Resources.');
    fireEvent.click(tab('Resources')!);
    expect(await screen.findByText('Memory keeps growing')).toBeDefined();
    expect(screen.getByText('450 MB JavaScript memory added in an hour')).toBeDefined();
  });

  it('saves changed warning limits', async () => {
    const onSave = vi.fn();
    const value: RunawaySettings = {
      enabled: true, repeatPerSecond: 3, repeatMinutes: 15, repeatEvenness: 0.7, repeatTimesUsual: 5, expected: [], cpuCores: 0.7, cpuMinutes: 13,
      cpuWindowMinutes: 15, freezesPerHour: 20, memoryGrowthMb: 300, memoryLimitMb: 2000, storageHourlyMb: 5, storageJumpMb: 100, interruptAfterMinutes: 30,
    };
    render(<ObservabilityPage data={{}} warningSettings={{ value, onSave }} />);
    fireEvent.click(screen.getByLabelText('Warn about work that does not stop'));
    fireEvent.change(screen.getByLabelText('Freezes within an hour'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Names that are meant to repeat, one a line'), { target: { value: 'poll\n\n sync ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Warning limits were saved.')).toBeDefined();
    expect(onSave).toHaveBeenCalledWith({ ...value, enabled: false, freezesPerHour: 5, expected: ['poll', 'sync'] });
  });

  it('says the warning limits were saved when the host updates them while saving', async () => {
    const first: RunawaySettings = {
      enabled: true, repeatPerSecond: 3, repeatMinutes: 15, repeatEvenness: 0.7, repeatTimesUsual: 5, expected: [], cpuCores: 0.7, cpuMinutes: 13,
      cpuWindowMinutes: 15, freezesPerHour: 20, memoryGrowthMb: 300, memoryLimitMb: 2000, storageHourlyMb: 5, storageJumpMb: 100, interruptAfterMinutes: 30,
    };
    function Host() {
      const [value, setValue] = useState(first);
      return <ObservabilityPage data={{}} warningSettings={{ value, onSave: next => setValue({ ...first, ...next }) }} />;
    }
    render(<Host />);
    fireEvent.change(screen.getByLabelText('Freezes within an hour'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Warning limits were saved.')).toBeDefined();
    expect(screen.getByLabelText<HTMLInputElement>('Freezes within an hour').value).toBe('5');
  });

  it('offers the tabs for what the reader has, each timing tab asking for its own kind', async () => {
    const readTimings = vi.fn(answer([]));
    render(<ObservabilityPage data={{ readTimings }} />);
    expect(tab('Server')).not.toBeNull();
    expect(tab('Database')).not.toBeNull();
    expect(tab('Outside services')).not.toBeNull();
    expect(tab('AI')).toBeNull();
    expect(tab('Jobs')).toBeNull();
    fireEvent.click(tab('Database')!);
    expect(await screen.findByText('No database queries in this time range.')).toBeDefined();
    expect(readTimings).toHaveBeenLastCalledWith(expect.objectContaining({ kinds: ['db.query'] }));
  });

  it('takes the job counts from the totals read, not from the listed jobs', async () => {
    const totals = async () => ({
      queued: 1204, running: 0, stuck: null, oldestQueuedAt: null, succeeded: 0, failed: 0, canceled: 0, interrupted: 0, truncated: false,
    });
    render(<ObservabilityPage data={{ readJobTotals: totals, readJobs: answer([]) }} locale="en-US" />);
    expect(await screen.findByText('1,204')).toBeDefined();
    expect(screen.getByText('Waiting')).toBeDefined();
    // Zero and unknown figures take no room.
    for (const empty of ['Running', 'Stuck', 'Succeeded', 'Canceled', 'Interrupted']) expect(screen.queryByText(empty)).toBeNull();
  });

  it('adds up memory readings by process, weighted by how many each point holds', async () => {
    const point = (bucketStart: number, samples: number, rssAverage: number, rssMax: number) => ({
      bucketStart, bucketMs: 60_000, role: 'daemon', samples, rssAverage, rssMax,
      heapUsedAverage: null, heapUsedMax: null, cpuCoresAverage: null, cpuCoresMax: null,
    });
    const Chart = () => null;
    render(<ObservabilityPage data={{ readResourceSeries: answer([point(1, 30, 100e6, 150e6), point(2, 10, 200e6, 400e6)]) }}
      slots={{ Chart }} locale="en-US" />);
    expect(await screen.findByText('125')).toBeDefined();
    expect(screen.getByText('400')).toBeDefined();
  });

  it('shows how much each process grew, the one that grew most first', async () => {
    const none = { earlyLow: null, lateLow: null, high: null, growth: null };
    const row = (pid: number, growth: number) => ({
      role: 'daemon', pid, launchId: `l${pid}`, firstAt: 1, lastAt: 2, samples: 9,
      rss: { earlyLow: 100e6, lateLow: 100e6 + growth, high: 900e6, growth },
      heapUsed: none, external: none, arrayBuffers: none, sqlite: none,
    });
    render(<ObservabilityPage data={{ readProcessMemory: answer([row(7, 20e6), row(8, 300e6)]) }} locale="en-US" />);
    const names = (await screen.findAllByText(/^daemon \(/)).map(cell => cell.textContent);
    expect(names).toEqual(['daemon (8)', 'daemon (7)']);
    expect(screen.getByText('300')).toBeDefined();
  });

  it('shows page speed per page, and no slow figure for a measure too few views reported', async () => {
    const figure = (samples: number, p50: number, p95: number) => ({ samples, p50, p95 });
    const row = {
      page: '/documents/:id', views: 40, lastSeenAt: 1,
      firstContentMs: figure(40, 300, 800), largestContentMs: figure(40, 900, 2400), firstByteMs: figure(40, 50, 120),
      interactionDelayMs: figure(3, 80, 999), layoutShift: figure(40, 0, 0),
    };
    render(<ObservabilityPage data={{ readPagePaintTotals: answer([row]) }} locale="en-US" />);
    expect(await screen.findByText('/documents/:id')).toBeDefined();
    expect(screen.getByText('2,400')).toBeDefined();
    expect(screen.getByLabelText('At least 20 samples are needed.').textContent).toBe('\u2014');
    expect(screen.queryByText('999')).toBeNull();
  });

  it('opens on an overview of the areas the reader has, marking cut counts and listing only comparable calls', async () => {
    const operation = (name: string, count: number, p95Ms: number) => ({
      kind: 'http.request', name, count, failed: 0, p50Ms: 1, p90Ms: p95Ms, p95Ms, p99Ms: p95Ms, maxMs: p95Ms, totalMs: 1, lastSeenAt: 1,
    });
    const rows = [operation('GET /often', 30, 900), operation('GET /once', 1, 99_000)];
    const readTimings = vi.fn(async () => ({ rows, truncated: true }));
    render(<ObservabilityPage data={{ readTimings, readErrorGroups: answer([]) }} locale="en-US" />);
    expect(tab('Overview')!.getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByText('GET /often')).toBeDefined();
    expect(readTimings).toHaveBeenCalledWith(expect.objectContaining({ minCount: 20, sort: 'p95' }));
    expect(screen.queryByText('GET /once')).toBeNull();
    expect(screen.getByText('of 31 At least this many.')).toBeDefined();
  });

  it('shows the losses written in the store when this run has lost nothing', async () => {
    const readLosses = async () => ({ notSaved: 0, inStore: 4 });
    render(<ObservabilityPage data={{ readErrorGroups: answer([]), readLosses }} locale="en-US" />);
    expect(await screen.findByText('Records not saved, all runs')).toBeDefined();
    expect(screen.queryByText('Records not saved')).toBeNull();
  });

  it('opens an error group to its stored errors and stacks, and goes back', async () => {
    const group = {
      groupId: 'g1', origin: null, type: 'TypeError', code: null, location: null, message: 'no title',
      count: 1, firstSeenAt: 1, lastSeenAt: 1, versions: [], lastTraceId: null,
    };
    const stored = {
      errorId: 'e1', at: 1, operation: 'save', message: 'no title', stack: 'TypeError: no title\n    at save (src/a.ts:1:1)',
      traceId: null, appVersion: null,
    };
    const readErrorOccurrences = vi.fn(answer([stored]));
    render(<ObservabilityPage data={{ readErrorGroups: answer([group]), readErrorOccurrences }} activeTab="errors/server" />);
    fireEvent.click(await screen.findByRole('button', { name: 'TypeError: no title' }));
    expect(await screen.findByText(/at save/)).toBeDefined();
    expect(readErrorOccurrences).toHaveBeenCalledWith(expect.objectContaining({ groupId: 'g1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back to errors' }));
    expect(screen.queryByText(/at save/)).toBeNull();
  });

  it('asks every read for the picked version, offering the versions that ran in the time range', async () => {
    const launch = (appVersion: string | null) => ({ appVersion }) as never;
    const readLaunches = async () => ({ launches: [launch('2.0.0'), launch('1.0.0'), launch('2.0.0'), launch(null)], truncated: false });
    const readCrashes = vi.fn(answer([]));
    render(<ObservabilityPage data={{ readLaunches, readCrashes }} activeTab="errors/crashes" />);
    const select = await screen.findByRole('combobox', { name: 'Version' });
    expect([...select.querySelectorAll('option')].map(option => option.textContent)).toEqual(['All versions', '2.0.0', '1.0.0']);
    fireEvent.change(select, { target: { value: '1.0.0' } });
    await waitFor(() => expect(readCrashes).toHaveBeenLastCalledWith(expect.objectContaining({ appVersion: '1.0.0' })));
  });

  it('lists retained releases from the distinct version reader without reading the launch list', async () => {
    const readVersions = vi.fn(answer([{ appVersion: '2.0.0' }, { appVersion: '1.0.0' }]));
    const readLaunches = vi.fn(async () => ({ launches: [], truncated: false }));
    render(<ObservabilityPage data={{ readVersions, readLaunches, readCrashes: answer([]) }} activeTab="errors/crashes" />);
    const select = await screen.findByRole('combobox', { name: 'Version' });
    expect([...select.querySelectorAll('option')].map(option => option.textContent)).toEqual(['All versions', '2.0.0', '1.0.0']);
    expect(readLaunches).not.toHaveBeenCalled();
  });

  it('moves columns into the opened row, lowest drop order first, until the table stops scrolling', async () => {
    // jsdom has no layout: a table is taken to be 100 wide for each column heading it has.
    Object.defineProperties(HTMLElement.prototype, {
      scrollWidth: { configurable: true, get(this: HTMLElement) { return this.querySelectorAll('thead th').length * 100; } },
      clientWidth: { configurable: true, get: () => 750 },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth');
      Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
    });
    const figure = { samples: 40, p50: 1, p95: 2 };
    const row = {
      page: '/', views: 40, lastSeenAt: 1, firstContentMs: figure, largestContentMs: figure, firstByteMs: figure,
      interactionDelayMs: figure, layoutShift: figure,
    };
    const { container } = render(<ObservabilityPage data={{ readPagePaintTotals: answer([row]) }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show all figures' }));
    expect(screen.queryByRole('columnheader', { name: /Layout shift/ })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /Input delay/ })).not.toBeNull();
    const listed = [...container.querySelectorAll('.jini-obs-detail dt:not(.jini-obs-phone-item)')].map(node => node.textContent);
    expect(listed).toEqual(['Layout shift, slow']);
  });

  it('shows seconds once a figure reaches ten, keeping two digits of one under a second', async () => {
    const row = { ...totals('model', 30), firstReplyP50Ms: 30, firstReplyP95Ms: 91_000 };
    render(<ObservabilityPage data={{ readAiTotals: answer([row]) }} locale="en-US" />);
    expect(await screen.findByText('91.0')).toBeDefined();
    expect(screen.getByText('0.03')).toBeDefined();
  });

  it('closes an opened failure when the selected time range changes', async () => {
    const row = { ...totals('model', 1), failedRuns: 1, failure: {
      lastFailedAt: 10, stillFailing: true, reasons: [{ text: 'Could not start', count: 1, lastAt: 10 }],
    } };
    const readAiTotals = vi.fn(answer([row]));
    render(<ObservabilityPage data={{ readAiTotals }} activeTab="ai/models" />);
    fireEvent.click(await screen.findByRole('button', { name: 'model' }));
    expect(await screen.findByText('Could not start')).toBeDefined();
    readAiTotals.mockResolvedValue({ rows: [], truncated: false });
    fireEvent.change(screen.getByRole('combobox', { name: 'Time range' }), { target: { value: '1h' } });
    await screen.findByText('No AI runs in this time range.');
    expect(screen.queryByText('Could not start')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy details' })).toBeNull();
  });

  it('draws the memory readings as a line for each process, with the figures kept in a closed list', async () => {
    const point = (role: string, bucketStart: number, rssMax: number) => ({
      bucketStart, bucketMs: 60_000, role, samples: 1, rssAverage: rssMax, rssMax,
      heapUsedAverage: null, heapUsedMax: null, cpuCoresAverage: null, cpuCoresMax: null,
    });
    const rows = [point('daemon', 1, 100e6), point('daemon', 2, 200e6), point('page', 2, 500e6)];
    const { container } = render(<ObservabilityPage data={{ readResourceSeries: answer(rows) }} locale="en-US" />);
    expect(await screen.findByRole('img', { name: 'Memory over time' })).toBeDefined();
    // The plot runs from 100 MB to 500 MB; `page` has one reading, so it is a dot.
    expect([...container.querySelectorAll('.jini-obs-line')].map(node => node.getAttribute('d')))
      .toEqual(['M0.00 100.00L100.00 75.00', 'M100.00 0.00h0']);
    expect([...container.querySelectorAll('.jini-obs-dot')].map(node => node.getAttribute('d'))).toEqual(['M100.00 0.00h0']);
    expect(screen.getByText('Show figures').closest('details')!.open).toBe(false);
  });
});

describe('ObservabilityPage clearing and export', () => {
  it('shows the clear button only when the host can also ask first, and clears after a yes', async () => {
    const clearTrace = vi.fn(async () => ({ removed: 3 }));
    const data = { readErrorGroups: answer([]), clearTrace };
    const button = () => screen.queryByRole('button', { name: 'Clear recorded data' });
    render(<ObservabilityPage data={data} />);
    expect(button()).toBeNull();
    cleanup();
    const confirm = vi.fn(async () => false);
    render(<ObservabilityPage data={data} slots={{ confirm }} />);
    fireEvent.click(button()!);
    await waitFor(() => expect((button() as HTMLButtonElement).disabled).toBe(false));
    expect(clearTrace).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    fireEvent.click(button()!);
    expect(await screen.findByText('Recorded data was cleared.')).toBeDefined();
    expect(clearTrace).toHaveBeenCalledTimes(1);
  });

  it('gives export status its own tab, over the client only when asked for', async () => {
    const lastExport = { outcome: 'failed', at: '2026-01-01T00:00:00.000Z', host: 'collector.invalid', statusCode: 503 };
    const dropFailure = {
      lastFailedAt: Date.parse(lastExport.at), stillFailing: true,
      reasons: [{ text: 'The export queue was full.', count: 2, lastAt: Date.parse(lastExport.at) }],
    };
    const fetch = vi.fn(async () => Response.json({ exporters: [{ providerId: 'sentry', enabled: true, lastExport, dropped: 2, dropFailure }] }));
    expect(createObservabilityClient({ fetch, baseUrl: '/o' }, { reads: [] })).toEqual({});
    const data = createObservabilityClient({ fetch, baseUrl: '/o' }, { reads: [], exportStatus: true });
    render(<ObservabilityPage data={data} />);
    expect(tab('Export')).not.toBeNull();
    expect(await screen.findByText('collector.invalid')).toBeDefined();
    expect(fetch).toHaveBeenCalledWith('/o/export/status', expect.objectContaining({ method: 'GET' }));
    fireEvent.click(screen.getByRole('button', { name: 'sentry' }));
    expect(screen.getByText('The export queue was full.')).toBeDefined();
    expect(screen.getByText('Last failed')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Copy details' })).toBeDefined();
  });
});

describe('ObservabilityPage export settings', () => {
  it('saves a stored secret by name, and drops hidden headers when the address changes', async () => {
    const onSave = vi.fn(async () => {});
    const value = {
      enabled: true as const, kinds: ['span' as const], aiFields: { model: false, toolNames: false, tokens: false },
      target: { endpoint: 'https://one.invalid', headers: { authorization: { credentialRef: 'first' } }, credentialRef: null },
    };
    render(<ObservabilityPage data={{}} exportSettings={{ value, onSave }} />);
    fireEvent.change(screen.getByLabelText('Address of the service'), { target: { value: 'https://two.invalid' } });
    fireEvent.change(screen.getByLabelText('Name of the stored secret'), { target: { value: 'second' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Export settings were saved.')).toBeDefined();
    expect(onSave.mock.calls).toEqual([[{
      enabled: true, kinds: ['span'], aiFields: value.aiFields,
      target: { endpoint: 'https://two.invalid', credentialRef: 'second' },
    }]]);
  });

  it('says the export settings were saved when the host updates them while saving', async () => {
    function Host() {
      const [value, setValue] = useState<ObservabilityExportSettings>({ enabled: false });
      return <ObservabilityPage data={{}} exportSettings={{ value, onSave: setValue }} />;
    }
    render(<Host />);
    fireEvent.click(screen.getByLabelText('Send recorded figures to another service'));
    fireEvent.change(screen.getByLabelText('Address of the service'), { target: { value: 'https://two.invalid' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Export settings were saved.')).toBeDefined();
  });
});

it('uses the public page hooks even if extra props are passed', () => {
  expectTypeOf<Parameters<typeof ObservabilityPage>[0]>().not.toHaveProperty('useAddressHook');
  expectTypeOf<Parameters<typeof ObservabilityPage>[0]>().not.toHaveProperty('useScopeHook');
  expectTypeOf<ObservabilityToolGap>().not.toHaveProperty('chatId');
  const injected = vi.fn(() => { throw new Error('unexpected hook'); });
  const extras = { useAddressHook: injected, useScopeHook: injected };
  render(<ObservabilityPage data={{}} {...extras} />);
  expect(injected).not.toHaveBeenCalled();
});

it('compares releases on the page and can save the selected baseline', async () => {
  const timing = { kind: 'operation', name: 'load', count: 30, failed: 0, p95Ms: 20 };
  const baseline = { since: 100, until: 200, timingCount: 30, errorCount: 0, timings: [timing], errors: [], truncated: false };
  const after = { ...timing, p95Ms: 40 };
  const readVersionComparison = vi.fn(async () => ({
    baseline, candidate: { ...baseline, timings: [after] }, baselineSavedAt: null,
    minCount: 20, slowdowns: [{ baseline: timing, candidate: after }], newErrors: [],
  }));
  const saveVersionBaseline = vi.fn(async () => ({ savedAt: 200 }));
  render(<ObservabilityPage data={{ readVersionComparison, saveVersionBaseline }} defaultTab="comparison" />);
  fireEvent.change(screen.getByLabelText('Baseline'), { target: { value: '1.0' } });
  fireEvent.change(screen.getByLabelText('Candidate'), { target: { value: '1.1' } });
  fireEvent.click(screen.getByRole('button', { name: /^Compare$/ }));
  expect(await screen.findByText('operation · load · P95 20 → 40 ms (30 → 30)')).toBeDefined();
  expect(readVersionComparison).toHaveBeenCalledWith(expect.objectContaining({
    releaseKind: 'version', baseline: '1.0', candidate: '1.1', minCount: 20,
  }));
  fireEvent.click(screen.getByRole('button', { name: 'Save or replace baseline' }));
  expect(await screen.findByText('Baseline saved')).toBeDefined();
  expect(saveVersionBaseline).toHaveBeenCalledWith(expect.objectContaining({ releaseKind: 'version', baseline: '1.0' }));
});
