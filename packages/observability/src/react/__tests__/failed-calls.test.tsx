// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TimedTraceSpan } from '@jini-ai/core/contracts/observability';
import type { ObservabilityTableProps } from '@jini-ai/core/contracts/observability-module';
import type { ComponentType, ReactNode } from 'react';
import { pageSlots } from '../kit.js';
import { ObservabilityPage } from '../page.js';

afterEach(cleanup);

const answer = <Row,>(rows: readonly Row[]) => async () => ({ rows, truncated: false });
const texts = (container: HTMLElement, selector: string) => [...container.querySelectorAll(selector)].map(node => node.textContent);
const usage = { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null };
const run = (model: string, toolErrors: number) => ({
  runId: model, traceId: `trace-${model}`, launchId: null, agentId: 'agent', provider: null, model, startedAt: 1, endedAt: 2,
  outcome: 'succeeded' as const, usage, waitedMs: null, firstReplyMs: null, retries: null, turns: 1, toolCalls: 3, toolErrors, errorCode: null,
});
const span = (spanId: string, name: string, failed: boolean, more: Partial<TimedTraceSpan> = {}): TimedTraceSpan =>
  ({ spanId, parentSpanId: null, kind: 'tool_call', name, startedAt: 1, durationMs: 5, failed, ...more });
const button = (name: string) => screen.getByRole('button', { name }).closest('th')!.querySelector('.jini-obs-more');

describe('the failed tool calls of a run', () => {
  it('are listed with their input and message when the row is opened in place', async () => {
    const readTraceSpans = vi.fn(async () => ({ truncated: true, spans: [
      span('a', 'files.read', false),
      span('b', 'files.write', true, { input: '{"path":"report.md"}', reason: 'Permission denied' }),
      span('c', 'web.fetch', true),
      span('d', 'turn model', true, { kind: 'turn' }),
    ] }));
    const { container } = render(<ObservabilityPage data={{ readAiRuns: answer([run('broken', 2), run('clean', 0)]), readTraceSpans }} />);
    await screen.findByRole('button', { name: 'broken' });
    expect(button('clean')?.classList.contains('jini-obs-more--always')).toBe(false);
    expect(readTraceSpans).not.toHaveBeenCalled();

    fireEvent.click(button('broken')!);
    await screen.findByText('files.write');
    expect(button('broken')?.classList.contains('jini-obs-more--always')).toBe(true);
    expect(texts(container, '.jini-obs-calls strong')).toEqual(['files.write', 'web.fetch']);
    expect(texts(container, '.jini-obs-calls dd')).toEqual(['{"path":"report.md"}', 'Permission denied', 'not recorded', 'not recorded']);
    expect(screen.getByText('There are more steps than are shown here.')).toBeDefined();
    expect(readTraceSpans.mock.calls).toEqual([[{ traceId: 'trace-broken', limit: 500 }]]);
  });

  it('says so when the trace holds none', async () => {
    const readTraceSpans = async () => ({ truncated: false, spans: [] });
    render(<ObservabilityPage data={{ readAiRuns: answer([run('broken', 1)]), readTraceSpans }} />);
    await screen.findByRole('button', { name: 'broken' });
    fireEvent.click(button('broken')!);
    expect(await screen.findByText('No failed tool calls were stored for this trace.')).toBeDefined();
  });

  it('shows why they could not be read', async () => {
    const readTraceSpans = async () => { throw new Error('unreachable'); };
    render(<ObservabilityPage data={{ readAiRuns: answer([run('broken', 1)]), readTraceSpans }} />);
    await screen.findByRole('button', { name: 'broken' });
    fireEvent.click(button('broken')!);
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeDefined();
  });
});

describe('a row with nothing more to show', () => {
  const Table = pageSlots().Table as ComponentType<ObservabilityTableProps<ReactNode> & { useFitHook?: () => unknown }>;
  const fitted = () => ({ box: () => {}, level: 1 });
  const props = { caption: 'Runs', data: {
    schemaVersion: 1, truncated: false, columns: ['Model', 'Agent', 'When'].map(name => ({ name, type: 'string' as const })),
    rows: [['small', 'cli', 'today']],
  } satisfies ObservabilityTableProps['data'], emptyText: 'None.' };
  const model = { label: 'Model', primary: true };
  const when = { label: 'When', primary: true };

  it.each([
    ['only a line under the name is put away', [model, { label: 'Agent', underName: true, dropOrder: 1 }, when], null],
    ['every column has its place', [model, { label: 'Agent', primary: true }, when], null],
    ['a column is off a narrow screen alone', [model, { label: 'Agent' }, when], 'jini-obs-more jini-obs-more--phone'],
    ['a column is put away', [model, { label: 'Agent', dropOrder: 1 }, when], 'jini-obs-more jini-obs-more--fitted'],
  ])('has the button that fits when %s', (_, columns, classes) => {
    const { container } = render(<Table {...props} columns={columns} useFitHook={fitted} />);
    expect(container.querySelector('.jini-obs-more')?.getAttribute('class') ?? null).toBe(classes);
  });
});

it('opens a failed call under the selected machine filters alongside a host action', async () => {
  const readAiRuns = vi.fn(answer([run('scoped', 1)]));
  const readTraceSpans = vi.fn(async () => ({ truncated: false, spans: [span('s', 'files.read', true)] }));
  const machine = { arch: 'arm64', computerFamily: 'Laptop' };
  render(<ObservabilityPage {...machine} data={{ readAiRuns, readTraceSpans }} actions={<button type="button">Inspect</button>} />);
  await screen.findByRole('button', { name: 'scoped' });
  expect(readAiRuns).toHaveBeenCalledWith(expect.objectContaining(machine));
  fireEvent.click(button('scoped')!);
  await screen.findByText('files.read');
  expect(readTraceSpans).toHaveBeenCalledWith({ traceId: 'trace-scoped', limit: 500 });
  expect(screen.getByRole('button', { name: 'Inspect' }).previousElementSibling).toBe(screen.getByRole('button', { name: 'Refresh' }));
});

it('shares one partial trace read without claiming a later failure was never stored', async () => {
  const steps = Array.from({ length: 501 }, (_, i) => span(String(i), 'call', i === 500));
  const readTraceSpans = vi.fn(async ({ limit = steps.length }: { limit?: number }) =>
    ({ truncated: limit < steps.length, spans: steps.slice(0, limit) }));
  render(<ObservabilityPage data={{ readAiRuns: answer([run('long', 1)]), readTraceSpans }} />);
  fireEvent.click(await screen.findByRole('button', { name: 'long' }));
  await screen.findByText('There are more steps than are shown here.', {}, { timeout: 5000 });
  expect.soft(readTraceSpans).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('No failed tool calls were stored for this trace.')).toBeNull();
});

it('shows a late failed tool returned separately from the timeline', async () => {
  const readTraceSpans = vi.fn(async () => ({ truncated: true, spans: [span('1', 'early', false)],
    failedCalls: [span('2', 'late', true)] }));
  render(<ObservabilityPage data={{ readAiRuns: answer([run('late failure', 1)]), readTraceSpans }} />);
  fireEvent.click(await screen.findByRole('button', { name: 'late failure' }));
  await screen.findByText('late');
  expect(readTraceSpans.mock.calls).toEqual([[{ traceId: 'trace-late failure', limit: 500, includeFailedCalls: true }]]);
});
