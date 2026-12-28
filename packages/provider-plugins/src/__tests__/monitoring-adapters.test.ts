import { expect, test, vi } from 'vitest';
import { createOtlpExporter } from '../observability-opentelemetry/exporter.js';
import { createPrometheusAlertAdapter, createPrometheusUptimeAdapter } from '../observability-opentelemetry/prometheus-monitoring.js';
import { createSentrySourceMapAdapter } from '../observability-sentry/source-map.js';

test('uploads a selected map to its Sentry release using a scoped credential and no redirects', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 201 }));
  const upload = createSentrySourceMapAdapter({
    fetch, origin: 'https://us.sentry.io', organization: 'team', project: 'frontend', resolveToken: async () => 'test-credential',
  });
  const sourceMap = { release: 'v1+build', asset: '~/dist/editor.js.map', content: new TextEncoder().encode('{"version":3}') };
  await upload.upload({ sourceMap });
  const [url, options] = fetch.mock.calls[0]!;
  expect(url).toBe('https://us.sentry.io/api/0/projects/team/frontend/releases/v1%2Bbuild/files/');
  expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { authorization: 'Bearer test-credential' } });
  const body = options?.body as FormData;
  expect(body.get('name')).toBe('~/dist/editor.js.map');
  expect(await (body.get('file') as File).text()).toBe('{"version":3}');
  await expect(upload.upload({ sourceMap: { ...sourceMap, release: '..' } })).rejects.toThrow('Invalid source map release.');
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('surfaces a source map timeout without copying transport details', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new DOMException('private transport details', 'TimeoutError'));
  const upload = createSentrySourceMapAdapter({
    fetch, origin: 'https://us.sentry.io', organization: 'team', project: 'frontend', resolveToken: async () => 'test-credential',
  });
  const sourceMap = { release: 'v1', asset: '~/editor.js.map', content: new TextEncoder().encode('{"version":3}') };
  await expect(upload.upload({ sourceMap })).rejects.toMatchObject({
    message: 'The source map upload could not be sent.', cause: 'TIMEOUT',
  });
});

test('ships only explicitly exported, masked log records to the OTLP log endpoint', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 200 }));
  const exporter = createOtlpExporter({ target: { endpoint: 'https://collector.example.test', credentialRef: null }, resolveCredential: async () => undefined }, { fetch });
  await exporter.exportLogs({ records: [] });
  expect(fetch).not.toHaveBeenCalled();
  await exporter.exportLogs({ records: [{ at: 1000, level: 'warn', subsystem: 'forms', message: 'Rejected person@example.test' }] });
  const [url, options] = fetch.mock.calls[0]!;
  expect(url).toBe('https://collector.example.test/v1/logs');
  expect(options?.body).toContain('Rejected');
  expect(options?.body).toContain('WARN');
  expect(options?.body).not.toContain('person@example.test');
});

test('projects host-owned alert rules and removes a disabled rule', async () => {
  const rules = { put: vi.fn(async () => {}), remove: vi.fn(async () => {}) };
  const adapter = createPrometheusAlertAdapter({ rules, counterName: () => 'form_submit_failed_total' });
  const rule = { id: 'submit', enabled: true, symptom: 'form.submit.failed', windowSeconds: 60, threshold: 2, destinationRef: 'operations' } as const;
  await adapter.put({ rule });
  expect(rules.put).toHaveBeenCalledExactlyOnceWith({ id: 'submit', value: {
    alert: 'MonitoringSymptom', expr: 'sum(increase(form_submit_failed_total[60s])) >= 2',
    labels: { rule_id: 'submit', symptom: 'form.submit.failed', destination: 'operations' },
  } });
  await adapter.put({ rule: { ...rule, enabled: false } });
  expect(rules.remove).toHaveBeenCalledExactlyOnceWith({ id: 'submit' });
});

test('adds uptime targets only after host admission', async () => {
  const scrapes = { put: vi.fn(async () => {}), remove: vi.fn(async () => {}) };
  const assertPublicUrl = vi.fn().mockRejectedValueOnce(new Error('not admitted')).mockResolvedValueOnce(undefined);
  const adapter = createPrometheusUptimeAdapter({ scrapes, exporterAddress: 'prober:9115', exporterModule: 'http_2xx', assertPublicUrl });
  const check = { id: 'status', enabled: true, url: 'https://example.test/status', intervalSeconds: 60, timeoutSeconds: 5 };
  await expect(adapter.put({ check })).rejects.toThrow('not admitted');
  expect(scrapes.put).not.toHaveBeenCalled();
  await adapter.put({ check });
  expect(scrapes.put).toHaveBeenCalledExactlyOnceWith({ id: 'status', value: {
    job_name: 'uptime-status', metrics_path: '/probe', scrape_interval: '60s', scrape_timeout: '5s',
    params: { module: ['http_2xx'] }, static_configs: [{ targets: ['https://example.test/status'] }],
    relabel_configs: [
      { source_labels: ['__address__'], target_label: '__param_target' },
      { source_labels: ['__param_target'], target_label: 'instance' },
      { target_label: '__address__', replacement: 'prober:9115' },
    ],
  } });
});
