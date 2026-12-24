import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { ExportedRecord } from '@jini-ai/core/contracts/observability-module';
import { createOtlpExporter } from '../observability-opentelemetry/exporter.js';

const key = `sk-ant-api03-${'a'.repeat(40)}`;
const base = { at: 1_700_000_000_000, appVersion: '1.0.0', role: 'main' };
const planted = `no ${key} for person@example.com at +1 (555) 123-4567 in /Users/person/notes.txt`;

const records = [
  {
    ...base, kind: 'span', traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), parentSpanId: null, operation: 'job',
    name: 'nightly', durationMs: 12, outcome: 'error', failed: true, errorCode: 'E_STORE',
    prompt: 'the planted prompt', address: '12 Planted Road',
  },
  { ...base, kind: 'metric', name: 'jini.job.duration', type: 'histogram', value: 12, unit: 'ms' },
  {
    ...base, kind: 'error', groupId: 'c'.repeat(16), origin: null, type: 'TypeError', code: 'E_STORE', traceId: null,
    message: `The store is closed: ${planted}`, stack: `TypeError: closed\n    at open (${planted}:1:1)`,
    prompt: 'the planted prompt',
  },
] as unknown as readonly ExportedRecord[];

function exporterTo(status: number) {
  const sent: { url: string; init: RequestInit }[] = [];
  const exporter = createOtlpExporter(
    {
      target: { endpoint: 'https://collector.example/', credentialRef: 'collector-token' },
      resolveCredential: async () => 'stored-token',
    },
    {
      fetch: async (url, init) => {
        sent.push({ url: String(url), init: init! });
        return new Response('the response body', { status });
      },
    },
  );
  return { exporter, sent };
}

test('each kind reaches its OTLP path, signed, with error text masked and extra fields left behind', async () => {
  const { exporter, sent } = exporterTo(200);
  await exporter.export(records);
  assert.deepEqual(sent.map(request => request.url), ['traces', 'metrics', 'logs'].map(signal => `https://collector.example/v1/${signal}`));
  for (const { init } of sent) {
    assert.equal(init.redirect, 'error');
    assert.equal((init.headers as Record<string, string>)['authorization'], 'Bearer stored-token');
  }
  const bodies = sent.map(request => String(request.init.body)).join('\n');
  for (const secret of [key, 'person@example.com', '123-4567', '/Users/person', 'planted prompt', 'Planted Road']) {
    assert.ok(!bodies.includes(secret), secret);
  }
  const logs = String(sent[2]!.init.body);
  for (const kept of ['The store is closed', 'at open', 'exception.stacktrace', 'E_STORE', 'TypeError']) assert.ok(logs.includes(kept), kept);
});

test('a refused batch rejects with the status and nothing from the response', async () => {
  const { exporter } = exporterTo(401);
  await assert.rejects(exporter.export(records), (error: Error & { statusCode?: number }) =>
    error.statusCode === 401 && !error.message.includes('response body') && !error.message.includes('stored-token'));
});

test('a refused signal does not stop the errors in the same batch', async () => {
  const sent: string[] = [];
  const exporter = createOtlpExporter(
    { target: { endpoint: 'https://collector.example', credentialRef: null }, resolveCredential: async () => undefined },
    { fetch: async url => { sent.push(String(url)); return new Response('', { status: String(url).endsWith('/v1/traces') ? 404 : 200 }); } },
  );
  await assert.rejects(exporter.export(records));
  assert.ok(sent.includes('https://collector.example/v1/logs'));
});
