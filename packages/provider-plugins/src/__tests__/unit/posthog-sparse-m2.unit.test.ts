import { afterEach, expect, test, vi } from 'vitest';
import { PostHog } from 'posthog-node';
import { createPostHogProductAnalyticsAdapter as rawPostHogAdapter, type PostHogAdapterOptions } from '../../analytics-posthog/posthog.js';
import { describeTelemetryFailure } from "../observability-host.js";

/** The host binds diagnostics' failure classifier; these tests bind the real one the same way. */
const createPostHogProductAnalyticsAdapter = (required: { config: Parameters<typeof rawPostHogAdapter>[0]["config"] }, options?: Parameters<typeof rawPostHogAdapter>[1]) => rawPostHogAdapter({ ...required, describeTelemetryFailure }, options);

afterEach(() => { vi.restoreAllMocks(); });

test('sparse server events omit empty traits, groups, and absent AI content', async () => {
  const capture = vi.spyOn(PostHog.prototype, 'capture').mockImplementation(() => {});
  const resource = createPostHogProductAnalyticsAdapter({ config: { enabled: true, apiKey: 'phc_fixture',
    host: 'https://collector.invalid', includePromptsAndResponses: true,
    attribution: { attributes: { site_id: 'site-1' }, groups: {} },
  } });
  try {
    resource.port.identify({ userId: 'person' });
    resource.port.captureAiGeneration!({ userId: 'person', properties: { model: 'fixture', extra: 'private' } });
    expect(capture.mock.calls).toEqual([
      [{ distinctId: 'person', event: '$identify', properties: { site_id: 'site-1', $process_person_profile: false } }],
      [{ distinctId: 'person', event: '$ai_generation', properties: { $ai_model: 'fixture', site_id: 'site-1', $process_person_profile: false } }],
    ]);
    expect(resource.port.includeAiContent).toBe(true);
  } finally { await resource.dispose(); }
});

test('retired SDK transport acknowledges dropped exports with empty response readers and never sends them', async () => {
  const clients: PostHog[] = [];
  const shutdown = PostHog.prototype.shutdown;
  vi.spyOn(PostHog.prototype, 'shutdown').mockImplementation(function (this: PostHog, ...args) {
    // Observe the SDK boundary while retaining its real queue draining and shutdown lifecycle.
    clients.push(this);
    return shutdown.apply(this, args);
  });
  const request = vi.fn<NonNullable<PostHogAdapterOptions['fetch']>>(
    async () => ({ status: 200, text: async () => 'sent', json: async () => ({ sent: true }) }),
  );
  const retirement = new AbortController();
  const resource = createPostHogProductAnalyticsAdapter({ config: {
    enabled: true, apiKey: 'phc_fixture', host: 'https://collector.invalid',
  } }, { signal: retirement.signal, fetch: request });
  resource.port.capture({ name: 'queued-before-retirement', userId: 'installation' });
  retirement.abort();
  await resource.dispose();
  expect(clients).toHaveLength(1);
  const response = await clients[0]!.fetch('https://collector.invalid/batch/', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('');
  expect(await response.json()).toEqual({});
  expect(request.mock.calls).toEqual([]);
});
