import { expect, it, vi } from 'vitest';
import { createBrowserObservabilityPort, type BrowserObservabilityEvent } from '../../browser.js';
import { createBrowserActivity, recordPage } from '../index.js';

it('takes an ordered snapshot of page, tool and request labels at error time', async () => {
  const sent: BrowserObservabilityEvent[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_, options) => {
    sent.push(...JSON.parse(String(options?.body)) as BrowserObservabilityEvent[]);
    return new Response();
  });
  const activity = createBrowserActivity({
    labels: { page: ['/items', '/items/:id'], click: ['save'], request: ['/api/items/:id'], tool: ['items/save'] },
  }, { now: () => 100 });
  const port = createBrowserObservabilityPort({ path: '/ingest' }, { fetch, activity });
  const recording = recordPage({ page: '/items', observability: port }, { activity });
  activity.record({ kind: 'click', label: 'save' });
  activity.record({ kind: 'click', label: 'typed-text' });
  recording.moved({ page: '/items/:id' });
  port.trackOperation({ name: 'items/save' });
  port.trackRequest({ method: 'GET', path: '/api/items/private' }).end({ routePattern: '/api/items/:id', statusCode: 500 });
  void port.reportError({ error: new Error('Failed'), context: { operation: 'test.save' } });
  activity.record({ kind: 'click', label: 'save' });
  await port.flush();
  const error = sent.find(event => event.type === 'error');
  expect(error?.activity).toEqual([
    { kind: 'page', label: '/items', ageMs: 0 }, { kind: 'click', label: 'save', ageMs: 0 },
    { kind: 'page', label: '/items/:id', ageMs: 0 }, { kind: 'tool', label: 'items/save', ageMs: 0 },
    { kind: 'request', label: '/api/items/:id', ageMs: 0 },
  ]);
  expect(JSON.stringify(sent)).not.toContain('private');
  recording.dispose();
  port.dispose();
});

it('keeps only recent steps and bounds history on a busy page', () => {
  let at = 0;
  const activity = createBrowserActivity({ labels: { click: ['refresh'] } }, { now: () => at });
  for (at = 0; at < 100; at++) activity.record({ kind: 'click', label: 'refresh' });
  expect(activity.snapshot()).toHaveLength(12);
  expect(activity.snapshot()[0]?.ageMs).toBe(12);
  at += 60_000;
  expect(activity.snapshot()).toEqual([]);
});

it('leaves addresses and query values out even if configured as route labels', () => {
  const labels = ['https://example.test/a', '//example.test/a', '/go/https://example.test/a', '/a?id=123', '/a/:id'];
  const activity = createBrowserActivity({ labels: { request: labels } }, { now: () => 0 });
  for (const label of labels) activity.record({ kind: 'request', label });
  expect(activity.snapshot()).toEqual([{ kind: 'request', label: '/a/:id', ageMs: 0 }]);
});
