// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServerLogFilters } from '@jini-ai/core/contracts/site/platform-server-logs';
import { createLogBuffer } from '../../log-buffer.js';
import { readServerLogs } from '../../server-logs/read-server-logs.js';
import { ObservabilityPage } from '../page.js';

afterEach(cleanup);

const answer = <Row,>(rows: readonly Row[]) => async () => ({ rows, truncated: false });
const texts = (container: HTMLElement, selector: string) => [...container.querySelectorAll(selector)].map(node => node.textContent);
const step = (spanId: string, parentSpanId: string | null, name: string, startedAt: number) =>
  ({ spanId, parentSpanId, kind: 'db.query', name, startedAt, durationMs: 5, failed: false });
const spans = async () => ({ spans: [step('b', 'a', 'load account', 10), step('a', null, 'GET /account', 0)], truncated: false });

const group = {
  groupId: 'g1', origin: null, type: 'TypeError', code: null, location: null, message: null,
  count: 1, firstSeenAt: 1, lastSeenAt: 2, versions: [], lastTraceId: 't1',
};
const occurrence = { errorId: 'e1', at: 2, operation: 'load', message: null, stack: null, traceId: 't1', appVersion: null };

describe('a long error message', () => {
  const message = `{"error":"${'upstream refused '.repeat(24)}"}`;
  const title = `TypeError: ${message}`;

  it('stays whole in the name and title of the row, and in the view opened from it', async () => {
    const data = { readErrorGroups: answer([{ ...group, message }]), readErrorOccurrences: answer([occurrence]) };
    render(<ObservabilityPage data={data} />);
    const link = await screen.findByRole('button', { name: title });
    expect(link.textContent).toBe(title);
    expect(link.getAttribute('title')).toBe(title);
    fireEvent.click(link);
    expect((await screen.findByRole('heading', { level: 3, name: title })).textContent).toBe(title);
  });

  it('keeps the whole text in the title of a row that cannot be opened', async () => {
    render(<ObservabilityPage data={{ readErrorGroups: answer([{ ...group, message }]) }} />);
    expect((await screen.findByText(title)).getAttribute('title')).toBe(title);
    expect(screen.queryByRole('button', { name: title })).toBeNull();
  });
});

describe('one trace', () => {
  it('opens from an error, parents before their children', async () => {
    const readTraceSpans = vi.fn(spans);
    const data = { readErrorGroups: answer([group]), readErrorOccurrences: answer([occurrence]), readTraceSpans };
    const { container } = render(<ObservabilityPage data={data} />);
    fireEvent.click(await screen.findByRole('button', { name: 'TypeError' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Show steps' }));
    await screen.findByText('load account');
    expect(texts(container, '.jini-obs-step-name')).toEqual(['GET /account Database query', 'load account Database query']);
    expect(readTraceSpans).toHaveBeenCalledWith({ traceId: 't1', limit: 500 });
  });

  it.each([50, 51])('keeps the newest linked lines and reports omissions across %i distinct records', async count => {
    const buffer = createLogBuffer({ now: () => new Date(2) });
    for (let i = 1; i <= count; i++) {
      buffer.append({ source: 'server', level: 'error', message: `record ${i}`,
        ...(i > 1 ? { errorId: occurrence.errorId } : {}),
        ...(i <= 2 ? { traceId: occurrence.traceId } : {}) });
    }
    const logs = { read: () => ({ capturing: true, entries: buffer.entries().map(entry => ({ ...entry, source: 'server' as const })) }) };
    const data = {
      readErrorGroups: answer([group]), readErrorOccurrences: answer([occurrence]),
      readServerLogs: async (filters?: ServerLogFilters) => readServerLogs({ logs }, filters),
    };
    render(<ObservabilityPage data={data} defaultTab="errors" />);
    fireEvent.click(await screen.findByRole('button', { name: 'TypeError' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Show logs' }));
    expect(await screen.findByText(`record ${count}`)).toBeDefined();
    expect(screen.getAllByText(/^record \d+$/)).toHaveLength(50);
    expect.soft(screen.queryByText('There are more rows than are shown here.') !== null).toBe(count > 50);
    expect(screen.getAllByText('record 2')).toHaveLength(1);
    expect(screen.queryByText('record 1') !== null).toBe(count === 50);
  });

  it('opens from an error the log lines around it, said to be only that', async () => {
    const line = { seq: 1, at: '1970-01-01T00:00:01.000Z', level: 'error' as const, source: 'server' as const, message: 'pool closed' };
    const readServerLogs = vi.fn(async (filters: { sinceIso?: string | undefined } = {}) => {
      const entries = filters.sinceIso === undefined ? [] : [line];
      return { entries, matched: entries.length, buffered: 1, truncated: false, capturing: true };
    });
    const data = { readErrorGroups: answer([group]), readErrorOccurrences: answer([occurrence]), readServerLogs };
    render(<ObservabilityPage data={data} defaultTab="errors" />);
    fireEvent.click(await screen.findByRole('button', { name: 'TypeError' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Show logs' }));
    expect(await screen.findByText('pool closed')).toBeDefined();
    expect(screen.getByText(/around the same time/)).toBeDefined();
    expect(readServerLogs).toHaveBeenCalledWith({ traceId: 't1', limit: 50 });
    expect(readServerLogs).toHaveBeenCalledWith({ sinceIso: '1969-12-31T23:59:55.002Z', untilIso: '1970-01-01T00:00:05.002Z', limit: 50 });
  });

  it('opens from a timing row, through the calls behind it', async () => {
    const readTimings = answer([{ kind: 'http.request', name: 'GET /account', count: 1, failed: 0, p50Ms: 1, p90Ms: 1, p95Ms: 1, p99Ms: 1, totalMs: 1, maxMs: 1, lastSeenAt: 5 }]);
    const readExamples = vi.fn(async () => [{ at: 5, durationMs: 40, outcome: null, failed: false, attributes: {}, traceId: 't2' }]);
    render(<ObservabilityPage data={{ readTimings, readExamples, readTraceSpans: spans }} activeTab="server" />);
    fireEvent.click(await screen.findByRole('button', { name: 'GET /account' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Show steps' }));
    expect(await screen.findByText('load account')).toBeDefined();
    expect(readExamples).toHaveBeenCalledWith(expect.objectContaining({ kind: 'http.request', name: 'GET /account' }));
  });

  it('expands only the chosen slow example and reads only its trace', async () => {
    const readTimings = answer([{ kind: 'http.request', name: 'GET /account', count: 2, failed: 0,
      p50Ms: 15, p90Ms: 40, p95Ms: 40, p99Ms: 40, totalMs: 55, maxMs: 40, lastSeenAt: 6 }]);
    const readExamples = async () => [
      { at: 5, durationMs: 40, outcome: null, failed: false, attributes: {}, traceId: 'slower' },
      { at: 6, durationMs: 15, outcome: null, failed: false, attributes: {}, traceId: 'faster' },
    ];
    const readTraceSpans = vi.fn(spans);
    render(<ObservabilityPage data={{ readTimings, readExamples, readTraceSpans }} activeTab="server" />);
    fireEvent.click(await screen.findByRole('button', { name: 'GET /account' }));
    const [slower, faster] = await screen.findAllByRole('button', { name: 'Show steps' });
    fireEvent.click(slower!);
    await screen.findByText('load account');
    expect(slower?.getAttribute('aria-expanded')).toBe('true');
    expect(faster?.getAttribute('aria-expanded')).toBe('false');
    expect(readTraceSpans.mock.calls).toEqual([[{ traceId: 'slower', limit: 500 }]]);
  });

  it('opens from an AI run, with what is not known said so', async () => {
    const usage = { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null };
    const run = {
      runId: 'r1', traceId: 't3', launchId: null, agentId: 'agent', provider: null, model: 'small', startedAt: 1, endedAt: null,
      outcome: null, usage, waitedMs: null, firstReplyMs: null, retries: null, turns: 1, toolCalls: 0, toolErrors: 0, errorCode: null,
    };
    const readTraceSpans = vi.fn(spans);
    render(<ObservabilityPage data={{ readAiRuns: answer([run]), readTraceSpans }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'small' }));
    expect(await screen.findByText('load account')).toBeDefined();
    expect(screen.getByText('r1')).toBeDefined();
    expect(screen.getAllByText('not known').length).toBeGreaterThan(5);
    expect(readTraceSpans).toHaveBeenCalledWith({ traceId: 't3', limit: 500 });
  });
});
