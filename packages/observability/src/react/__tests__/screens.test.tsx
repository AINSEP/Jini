// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorName, readableName } from '../error-title.js';
import { informative } from '../model.js';
import { ObservabilityPage, type ObservabilityPageProps } from '../page.js';

afterEach(cleanup);

const answer = <Row,>(rows: readonly Row[], truncated = false) => async () => ({ rows, truncated });
const group = {
  groupId: 'g1', origin: null, type: 'measure.sync', code: null, location: null, message: 'disk full',
  count: 1, firstSeenAt: 1_000, lastSeenAt: 90_000_000, versions: [], lastTraceId: null,
};
const occurrence = {
  errorId: 'e1', at: 2_000, operation: 'measure.sync', message: 'disk full',
  stack: 'Error: disk full\n    at sync', traceId: null, appVersion: null,
};
const tab = (name: string | RegExp) => screen.queryByRole('tab', { name });
const selected = (name: string | RegExp) => screen.getByRole('tab', { name }).getAttribute('aria-selected');
const control = (name: string) => screen.queryByRole('combobox', { name });
const refresh = () => screen.queryByRole('button', { name: 'Refresh' });

describe('a readable title for a dotted id', () => {
  it('words a dotted id, and leaves any other type as it is', () => {
    expect(errorName('measure.sync')).toBe('Measure sync failed');
    expect(errorName('mail.sendBatch.failed')).toBe('Mail send batch failed');
    expect(errorName('TypeError')).toBe('TypeError');
    expect(readableName('startup.load-config')).toBe('Startup load config');
    expect(readableName('GET /a.json')).toBe('GET /a.json');
  });

  it('takes the host\'s title first, and derives one when the host has none', () => {
    const errorTitle = (type: string) => (type === 'measure.sync' ? 'Measuring stopped' : undefined);
    expect(errorName('measure.sync', errorTitle)).toBe('Measuring stopped');
    expect(errorName('mail.send', errorTitle)).toBe('Mail send failed');
  });

  it.each<[string, ObservabilityPageProps['errorTitle'], string]>([
    ['derived', undefined, 'Measure sync failed: disk full'],
    ['given by the host', () => 'Measuring stopped', 'Measuring stopped: disk full'],
  ])('is %s in the table and the heading, with the id in the title, and says the message once', async (_, errorTitle, shown) => {
    const data = { readErrorGroups: answer([group]), readErrorOccurrences: answer([occurrence]) };
    const { container } = render(<ObservabilityPage data={data} errorTitle={errorTitle} defaultTab="errors" />);
    const link = await screen.findByRole('button', { name: shown });
    expect(link.getAttribute('title')).toBe('measure.sync: disk full');
    fireEvent.click(link);
    expect((await screen.findByRole('heading', { level: 3, name: shown })).getAttribute('title')).toBe('measure.sync: disk full');
    await waitFor(() => expect(container.querySelector('.jini-obs-occurrence pre')?.textContent).toBe('    at sync'));
    expect(container.querySelector('.jini-obs-occurrence > p')).toBeNull();
  });

  it('is used in the crash list', async () => {
    const crash = {
      kind: 'process_crash' as const, crashId: 'c1', at: 1, role: 'daemon', reason: 'uncaught', errorType: 'measure.sync',
      errorCode: null, locations: [], message: 'disk full', appVersion: null,
    };
    render(<ObservabilityPage data={{ readCrashes: answer([crash as never]) }} />);
    expect((await screen.findByText('Measure sync failed: disk full')).getAttribute('title')).toBe('measure.sync: disk full');
  });
});

describe('the errors tab', () => {
  it('opens on the first second-level tab with rows, and counts each one', async () => {
    const readErrorGroups = async (query?: { excludeOrigins?: readonly string[] }) =>
      ({ rows: query?.excludeOrigins ? [group] : [], truncated: query?.excludeOrigins !== undefined });
    const onTabChange = vi.fn();
    render(<ObservabilityPage data={{ readErrorGroups, readCrashes: answer([]) }} defaultTab="errors" onTabChange={onTabChange} />);
    await waitFor(() => expect(selected('Server 1+')).toBe('true'));
    expect(tab('Browser 0')).not.toBeNull();
    expect(tab('Crashes 0')).not.toBeNull();
    fireEvent.click(tab('Browser 0')!);
    expect(onTabChange).toHaveBeenLastCalledWith('errors/browser');
    expect(await screen.findByText('No browser errors in this time range.')).toBeDefined();
    expect(selected('Browser 0')).toBe('true');
  });

  it('chooses again on the next visit', async () => {
    const readErrorGroups = async () => ({ rows: [], truncated: false });
    const crash = { crashId: 'c1', at: 1, role: 'daemon', reason: 'uncaught', errorType: null, locations: [], appVersion: null };
    render(<ObservabilityPage data={{ readErrorGroups, readCrashes: answer([crash as never]), readServerLogs: async () => ({
      entries: [], matched: 0, buffered: 0, truncated: false, capturing: true,
    }) }} defaultTab="errors" />);
    await waitFor(() => expect(selected('Crashes 1')).toBe('true'));
    fireEvent.click(tab('Server')!);
    fireEvent.click(tab('Errors')!);
    await waitFor(() => expect(selected('Crashes 1')).toBe('true'));
  });

  it('leaves out a count that cannot be read, and shows the first tab', async () => {
    const failing = async () => { throw new Error('Down.'); };
    render(<ObservabilityPage data={{ readErrorGroups: failing, readCrashes: failing }} defaultTab="errors" />);
    expect(await screen.findByText('Down.')).toBeDefined();
    expect(selected('Browser')).toBe('true');
  });
});

describe('the page\'s controls', () => {
  const exportStatus = async () => [];
  const data = {
    readErrorGroups: answer([group]), readError: async () => ({ row: null }), readExportStatus: exportStatus,
    readVersionComparison: async () => { throw new Error('not asked'); },
  };

  it('are beside the title, and only those that change the screen', async () => {
    const view = render(<ObservabilityPage data={data as never} activeTab="errors/browser" />);
    const head = view.container.querySelector<HTMLElement>('.jini-obs-head')!;
    expect(within(head).getByRole('heading', { level: 2, name: 'Observability' })).toBeDefined();
    expect(within(head).getByRole('combobox', { name: 'Time range' })).toBeDefined();
    view.rerender(<ObservabilityPage data={data as never} activeTab="errors/find" />);
    expect(control('Time range')).toBeNull();
    expect(refresh()).not.toBeNull();
    view.rerender(<ObservabilityPage data={data as never} activeTab="export" />);
    expect(control('Time range')).toBeNull();
    expect(refresh()).not.toBeNull();
    view.rerender(<ObservabilityPage data={data as never} activeTab="comparison" />);
    expect(control('Time range')).not.toBeNull();
  });

  it('are none on a settings form alone, and the title can be the host\'s', () => {
    const value = { enabled: false as const };
    render(<ObservabilityPage data={{}} exportSettings={{ value, onSave: () => {} }} showTitle={false} />);
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(refresh()).toBeNull();
    expect(control('Time range')).toBeNull();
  });
});

describe('table columns', () => {
  it('leaves out one that is empty on every row, unless its dash says why', () => {
    const spec = (label: string, value: (row: number) => string | null, muted?: () => string) =>
      ({ label, value, ...(muted ? { muted } : {}) });
    const specs = [spec('Name', String), spec('Empty', () => null), spec('Dash', () => '\u2014'), spec('Why', () => null, () => 'too few'), spec('Same', () => 'x')];
    const labels = (repeated: boolean) => informative([1, 2], specs, { repeated }).map(entry => entry.label);
    expect(labels(false)).toEqual(['Name', 'Why', 'Same']);
    expect(labels(true)).toEqual(['Name', 'Why']);
    expect(informative([], specs)).toBe(specs);
  });

  it('shows first and last seen as one column, and drops the empty ones', async () => {
    render(<ObservabilityPage data={{ readErrorGroups: answer([group]) }} defaultTab="errors" locale="en-US" />);
    await screen.findByRole('table');
    const headings = screen.getAllByRole('columnheader').map(heading => heading.textContent);
    expect(headings).toEqual(['Error', 'Times', 'Seen\u2193']);
    expect(screen.getByText(/Jan 1.* \u2013 Jan 2/)).toBeDefined();
  });
});

describe('an empty screen', () => {
  it('has one line, with no search box', async () => {
    const readTimings = async () => ({ rows: [], truncated: false, recording: true });
    render(<ObservabilityPage data={{ readTimings }} activeTab="server" />);
    expect(await screen.findByText('No server requests in this time range.')).toBeDefined();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.queryByText('Recording is on.')).toBeNull();
  });

  it('has no zero tiles for jobs', async () => {
    const readJobTotals = async () => ({
      queued: 0, running: 0, stuck: 0, oldestQueuedAt: null, succeeded: 0, failed: 0, canceled: 0, interrupted: 0, truncated: false,
    });
    const { container } = render(<ObservabilityPage data={{ readJobTotals }} />);
    expect(await screen.findByText('No jobs in this time range.')).toBeDefined();
    expect(container.querySelector('.jini-obs-card')).toBeNull();
  });

  it('says the same for resources with no findings', async () => {
    const view = render(<ObservabilityPage data={{ readWarnings: answer([]), readFreezes: answer([]), readProcessMemory: answer([]) }} />);
    for (const name of ['Warnings', 'Memory growth', 'Freezes']) {
      fireEvent.click(screen.getByRole('tab', { name }));
      expect(await within(view.container).findByText('No memory growth or freezes recorded')).toBeDefined();
    }
  });

  it('has no zero tiles on the overview', async () => {
    const { container } = render(<ObservabilityPage data={{ readErrorGroups: answer([]), readCrashes: answer([]) }} />);
    await waitFor(() => expect(container.querySelector('.jini-obs-card')).toBeNull());
    expect(screen.getByText('No failures in this time range.')).toBeDefined();
  });
});

describe('the overview', () => {
  const timing = (name: string) => ({
    kind: 'startup', name, count: 30, failed: 0, p50Ms: 1, p90Ms: 2, p95Ms: 2, p99Ms: 2, maxMs: 2, totalMs: 3, lastSeenAt: 1,
  });

  it('words stage names, drops a repeated kind and says what the figures are', async () => {
    const readTimings = answer([timing('measure.sync'), timing('index.build')]);
    render(<ObservabilityPage data={{ readTimings, readErrorGroups: answer([]) }} />);
    expect((await screen.findByText('Measure sync')).getAttribute('title')).toBe('measure.sync');
    expect(screen.queryByText('Start-up step')).toBeNull();
    expect(screen.getByText(/^Typical: half of the calls were faster/)).toBeDefined();
  });

  it('words a failing job name as a link', async () => {
    const failure = { lastFailedAt: 1, stillFailing: true, reasons: [] };
    const readJobTotals = async () => ({
      queued: 0, running: 0, stuck: 0, oldestQueuedAt: null, succeeded: 0, failed: 1, canceled: 0, interrupted: 0, truncated: false,
      failures: [{ name: 'measure.sync', runs: 1, failed: 1, failure }],
    });
    render(<ObservabilityPage data={{ readJobTotals, readErrorGroups: answer([]) }} />);
    const link = await screen.findByRole('button', { name: 'Measure sync' });
    expect(link.className).toBe('jini-obs-link');
    expect(link.getAttribute('title')).toBe('measure.sync');
  });
});

describe('single calls', () => {
  it('are table rows, slowest first and said to be, with steps opened under their call', async () => {
    const readTimings = answer([{ ...{ kind: 'http.request', name: '/a', count: 2, failed: 1 }, p50Ms: 1, p90Ms: 1, p95Ms: 1, p99Ms: 1, maxMs: 1, totalMs: 1, lastSeenAt: 1 }]);
    const call = (at: number, durationMs: number, extra: object = {}) =>
      ({ at, durationMs, outcome: null, failed: false, attributes: {}, traceId: null, ...extra });
    const readExamples = async () => [call(1, 5, { outcome: 'ok', attributes: { region: 'north' } }), call(2, 50, { failed: true, traceId: 't' })];
    const readTraceSpans = async () => ({ spans: [], truncated: false });
    render(<ObservabilityPage data={{ readTimings, readExamples, readTraceSpans }} activeTab="server" />);
    fireEvent.click(await screen.findByRole('button', { name: '/a' }));
    const table = await screen.findByRole('table', { name: 'Single calls' });
    expect(screen.getByText('Sorted by duration, slowest first.')).toBeDefined();
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map(row => row.querySelector('.jini-obs-num')?.textContent)).toEqual(['50', '5']);
    expect(rows[1]!.textContent).toContain('regionnorth');
    fireEvent.click(within(table).getByRole('button', { name: 'Show steps' }));
    expect(await within(table).findByText('No steps were stored for this trace.')).toBeDefined();
    fireEvent.click(within(table).getByRole('button', { name: 'Hide steps' }));
    expect(within(table).queryByText('No steps were stored for this trace.')).toBeNull();
  });
});

describe('comparing releases', () => {
  const snapshot = (groupId: string, truncated: boolean) => ({
    since: 0, until: 1, timings: [], timingCount: 0, errorCount: 1, truncated,
    errors: [{ groupId, type: 'measure.sync', code: null, count: 1 }],
  });

  it('offers the recorded versions, lets another be typed and explains a dash', async () => {
    const launches = ['1.0', '2.0'].map(appVersion => ({ appVersion }));
    const readVersionComparison = vi.fn(async () => ({
      baseline: snapshot('a', true), candidate: snapshot('b', true), baselineSavedAt: null, minCount: 20, slowdowns: [], newErrors: [],
    }));
    const data = { readVersionComparison, readLaunches: async () => ({ launches }) };
    render(<ObservabilityPage data={data as never} />);
    await waitFor(() => expect(screen.getByLabelText<HTMLElement>('Baseline').tagName).toBe('SELECT'));
    fireEvent.change(screen.getByLabelText('Baseline'), { target: { value: '1.0' } });
    const candidate = screen.getByLabelText<HTMLSelectElement>('Candidate');
    fireEvent.change(candidate, { target: { value: [...candidate.options].at(-1)!.value } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Candidate' }), { target: { value: '3.0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
    expect(await screen.findAllByLabelText('The range has too many records to count this group.')).toHaveLength(2);
    expect(screen.getAllByRole('rowheader')[0]!.textContent).toContain('Measure sync failed');
    expect(readVersionComparison).toHaveBeenCalledWith(expect.objectContaining({ baseline: '1.0', candidate: '3.0' }));
    fireEvent.change(screen.getByLabelText('Release identifier'), { target: { value: 'commit' } });
    expect(screen.getByLabelText<HTMLElement>('Baseline').tagName).toBe('INPUT');
  });
});
