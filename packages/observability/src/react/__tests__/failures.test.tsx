// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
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
    expect(screen.queryByRole('link', { name: /Report a problem/ })).toBeNull();
  });

  it('says it has recovered and that nothing says why, and fills a report for the target', async () => {
    const recovered: FailureFacts = { lastFailedAt: 1_000, stillFailing: false, reasons: [] };
    render(<ObservabilityPage data={{ readTimings: answer([route(recovered)]) }} activeTab="server"
      reporting={{ email: 'help@example.com' }} />);
    await openRow();
    expect(screen.getByText('Not happening now: one succeeded after the last failure.')).toBeDefined();
    expect(screen.getByText('Nothing recorded says why it failed.')).toBeDefined();
    const link = screen.getByRole('link', { name: 'Report a problem' });
    expect(link.getAttribute('href')).toMatch(/^mailto:help@example\.com\?subject=Failing%3A%20%2Fsave&body=/);
  });

  it('leads from the first tab to the row of what is failing now', async () => {
    render(<ObservabilityPage data={{ readTimings: async query => ({
      rows: query?.kinds?.[0] === 'http.request' ? [route(why)] : [], truncated: false,
    }), readErrorGroups: answer([]) }} />);
    fireEvent.click(await screen.findByRole('button', { name: '/save' }));
    expect(await screen.findByText('disk full')).toBeDefined();
  });
});
