// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createObservabilityClient } from '../../client/index.js';
import { ObservabilityPage } from '../page.js';

afterEach(cleanup);

const answer = <Row,>(rows: readonly Row[]) => async () => ({ rows, truncated: false });
const usage = { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null };
const totals = (model: string, runs: number) => ({
  agentId: 'agent', provider: null, model, runs, failedRuns: 0, usage, retries: null,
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

  it('orders by the column pressed, then the other way round', async () => {
    const { container } = render(<ObservabilityPage data={{ readAiTotals: answer([totals('few', 30), totals('many', 500)]) }} />);
    const heading = await screen.findByRole('button', { name: 'Runs' });
    expect(names(container)).toEqual(['few', 'many']);
    fireEvent.click(heading);
    expect(names(container)).toEqual(['many', 'few']);
    fireEvent.click(heading);
    expect(names(container)).toEqual(['few', 'many']);
  });

  it('gives no slow-end figure for fewer than 20 runs', async () => {
    render(<ObservabilityPage data={{ readAiTotals: answer([totals('rare', 19)]) }} />);
    expect(await screen.findAllByText('too few to tell')).toHaveLength(2);
    expect(screen.queryByText('200')).toBeNull();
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

  it('shows a panel the host adds', () => {
    const addedPanels = [{ tab: 'errors', id: 'mine', title: 'Mine', Panel: () => <p>Host content</p> }];
    render(<ObservabilityPage data={{ readCrashes: answer([]) }} addedPanels={addedPanels} />);
    fireEvent.click(tab('Mine')!);
    expect(screen.getByText('Host content')).toBeDefined();
  });
});
