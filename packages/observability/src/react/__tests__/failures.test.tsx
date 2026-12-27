// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FailureFacts } from '@jini-ai/core/contracts/observability';
import { ObservabilityPage } from '../page.js';

afterEach(cleanup);

const answer = <Row,>(rows: readonly Row[]) => async () => ({ rows, truncated: false });
const figures = { p50Ms: 1, p90Ms: 1, p95Ms: 1, p99Ms: 1, totalMs: 1, maxMs: 1, lastSeenAt: 2_000 };
const route = (failure?: FailureFacts) => ({
  kind: 'http.request', name: '/save', count: 4, failed: failure === undefined ? 0 : 2, ...figures,
  ...(failure === undefined ? {} : { failure }),
});
const why: FailureFacts = { lastFailedAt: 1_000, stillFailing: true, reasons: [{ text: 'disk full', count: 2, lastAt: 1_000 }] };

const openRow = async () => fireEvent.click(await screen.findByRole('button', { name: '/save' }));

describe('a failure on the page', () => {
  it('leaves a count of zero unmarked', async () => {
    render(<ObservabilityPage data={{ readTimings: answer([route()]) }} activeTab="server" />);
    await screen.findByText('/save');
    expect(screen.queryByRole('img', { name: 'Needs attention' })).toBeNull();
  });

  it('marks a count, says why and that it still happens, and offers no report without a target', async () => {
    render(<ObservabilityPage data={{ readTimings: answer([route(why)]) }} activeTab="server" />);
    expect((await screen.findAllByRole('img', { name: 'Needs attention' })).length).toBeGreaterThan(0);
    await openRow();
    expect(screen.getByText('Still happening: the latest one failed.')).toBeDefined();
    expect(screen.getByText('disk full')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Copy details' })).toBeDefined();
    expect(screen.queryByRole('button', { name: /Preview .* report/ })).toBeNull();
  });

  it('says it has recovered and that nothing says why, and fills a report for the target', async () => {
    const recovered: FailureFacts = { lastFailedAt: 1_000, stillFailing: false, reasons: [] };
    render(<ObservabilityPage data={{ readTimings: answer([route(recovered)]) }} activeTab="server"
      reporting={{ email: 'help@example.com' }} />);
    await openRow();
    expect(screen.getByText('Not happening now: one succeeded after the last failure.')).toBeDefined();
    expect(screen.getByText('Nothing recorded says why it failed.')).toBeDefined();
    expect(screen.queryByRole('link', { name: 'Open email draft' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Preview email report' }));
    const link = screen.getByRole('link', { name: 'Open email draft' });
    expect(link.getAttribute('href')).toMatch(/^mailto:help@example\.com\?subject=Failing%3A%20%2Fsave&body=/);
  });

  it('previews the exact masked issue draft and replaces destination-supplied report fields', async () => {
    const failure = { ...why, reasons: [{ text: 'password="private test value"', count: 2, lastAt: 1_000 }] };
    render(<ObservabilityPage data={{ readTimings: answer([route(failure)]) }} activeTab="server"
      reporting={{ issueUrl: 'https://issues.example/new?template=bug&title=old&body=old' }} />);
    await openRow();
    expect(screen.queryByRole('link', { name: 'Open issue draft' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Preview issue report' }));
    const draft = new URL(screen.getByRole<HTMLAnchorElement>('link', { name: 'Open issue draft' }).href);
    const preview = screen.getByRole('region', { name: 'Preview issue report' });
    expect(draft.searchParams.get('template')).toBe('bug');
    expect(draft.searchParams.getAll('title')).toEqual(['Failing: /save']);
    expect(draft.searchParams.getAll('body')).toHaveLength(1);
    const body = draft.searchParams.get('body');
    expect(body).toContain('password');
    expect(body).not.toContain('private test value');
    expect(preview.querySelector('pre')?.textContent).toBe(`Failing: /save\n\n${body}`);
  });

  it('leads from the first tab to the row of what is failing now', async () => {
    render(<ObservabilityPage data={{ readTimings: async query => ({
      rows: query?.kinds?.[0] === 'http.request' ? [route(why)] : [], truncated: false,
    }), readErrorGroups: answer([]) }} />);
    fireEvent.click(await screen.findByRole('button', { name: '/save' }));
    expect(await screen.findByText('disk full')).toBeDefined();
  });

  it('cannot open an earlier failure while the new range is loading', async () => {
    let narrow = false;
    let finish!: () => void;
    const next = new Promise<void>(resolve => { finish = resolve; });
    const readTimings = async (query?: { activeFailures?: boolean; kinds?: readonly string[] }) => {
      if (!query?.activeFailures || query.kinds?.[0] !== 'http.request') return { rows: [], truncated: false };
      if (!narrow) return { rows: [route(why)], truncated: false };
      await next;
      return { rows: [], truncated: false };
    };
    render(<ObservabilityPage data={{ readTimings, readErrorGroups: answer([]) }} />);
    await screen.findByRole('button', { name: '/save' });
    narrow = true;
    fireEvent.change(screen.getByRole('combobox', { name: 'Time range' }), { target: { value: '1h' } });
    const old = screen.queryByRole<HTMLButtonElement>('button', { name: '/save' });
    if (old) fireEvent.click(old);
    expect(old?.disabled ?? true).toBe(true);
    await act(async () => finish());
    expect(screen.queryByText('disk full')).toBeNull();
    expect(screen.queryByRole('button', { name: '/save' })).toBeNull();
  });

  it('asks directly for active failures and offers a retry for a failed or cut read', async () => {
    let blocked = true;
    const readTimings = vi.fn(async (query?: { activeFailures?: boolean; kinds?: readonly string[] }) => {
      if (!query?.activeFailures || query.kinds?.[0] !== 'http.request') return { rows: [], truncated: false };
      if (blocked) throw Object.assign(new Error('Timing reads are busy.'), { code: 'sqlite_trace_busy' });
      return { rows: [route(why)], truncated: true };
    });
    render(<ObservabilityPage data={{ readTimings, readErrorGroups: answer([]) }} />);
    expect(await screen.findByText('Timing reads are busy.')).toBeDefined();
    expect(screen.getByText('sqlite_trace_busy')).toBeDefined();
    expect(readTimings).toHaveBeenCalledWith(expect.objectContaining({ activeFailures: true, kinds: ['http.request'] }));
    blocked = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: '/save' })).toBeDefined();
    expect(screen.getByText('The active failure list is incomplete.')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '/save' }));
    expect(await screen.findByText('disk full')).toBeDefined();
  });
});

describe('an opened error', () => {
  it('copies and reports its counts, times and newest stack', async () => {
    const group = {
      groupId: 'g1', origin: null, type: 'TypeError', code: null, location: null, message: null,
      count: 3, firstSeenAt: 1_000, lastSeenAt: 2_000, versions: [], lastTraceId: null,
    };
    const occurrence = { errorId: 'e1', at: 2_000, operation: 'load', message: null, stack: 'at load', traceId: null, appVersion: '2.1' };
    const copied: string[] = [];
    render(<ObservabilityPage data={{ readErrorGroups: answer([group]), readErrorOccurrences: answer([occurrence]) }}
      defaultTab="errors" reporting={{ email: 'help@example.com', copyText: async text => { copied.push(text); } }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'TypeError' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy details' }));
    await screen.findByText('Copied');
    expect(copied[0]).toContain('Version: 2.1\nTimes: 3\nFirst seen: 1970-01-01T00:00:01.000Z');
    expect(copied[0]).toContain('at load');
    fireEvent.click(screen.getByRole('button', { name: 'Preview email report' }));
    const preview = screen.getByRole('region', { name: 'Preview email report' });
    const href = screen.getByRole<HTMLAnchorElement>('link', { name: 'Open email draft' }).href;
    const draft = new URL(href);
    expect(preview.querySelector('pre')?.textContent).toBe(
      `${draft.searchParams.get('subject')}\n\n${draft.searchParams.get('body')}`,
    );
    expect(href)
      .toMatch(/^mailto:help@example\.com\?subject=Error%3A%20TypeError&body=/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('link', { name: 'Open email draft' })).toBeNull();
  });
});

describe('a count that is not known', () => {
  it('is not shown as zero when nothing is being recorded', async () => {
    const off = async () => ({ rows: [], truncated: false, recording: false });
    const { container } = render(<ObservabilityPage data={{ readErrorGroups: off, readCrashes: off }} />);
    await waitFor(() => expect(screen.getAllByText('Recording is off.', { selector: '.jini-obs-card p' })).toHaveLength(2));
    expect([...container.querySelectorAll('.jini-obs-figure')].map(figure => figure.textContent)).not.toContain('0');
  });

  it('says so when the stored count of lost records cannot be read, and what the count leaves out', async () => {
    const readLosses = async () => ({ notSaved: 3, note: 'Some are never counted.', inStoreUnread: true });
    render(<ObservabilityPage data={{ readErrorGroups: answer([]), readLosses }} />);
    expect(await screen.findByText('Records not saved, all runs')).toBeDefined();
    expect(screen.getByText(/The count written in the store could not be read\./)).toBeDefined();
    expect(screen.getByText('Since the app started. Some are never counted.')).toBeDefined();
  });
});
