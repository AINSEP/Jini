// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('opens from a timing row, through the calls behind it', async () => {
    const readTimings = answer([{ kind: 'http.request', name: 'GET /account', count: 1, failed: 0, p50Ms: 1, p95Ms: 1, p99Ms: 1, totalMs: 1, maxMs: 1 }]);
    const readExamples = vi.fn(async () => [{ at: 5, durationMs: 40, outcome: null, failed: false, attributes: {}, traceId: 't2' }]);
    render(<ObservabilityPage data={{ readTimings, readExamples, readTraceSpans: spans }} activeTab="server" />);
    fireEvent.click(await screen.findByRole('button', { name: 'GET /account' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Show steps' }));
    expect(await screen.findByText('load account')).toBeDefined();
    expect(readExamples).toHaveBeenCalledWith(expect.objectContaining({ kind: 'http.request', name: 'GET /account' }));
  });
});
