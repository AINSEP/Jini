// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { aiModelColumns } from '../columns.js';
import { pageSlots } from '../kit.js';
import { memoryByRole } from '../series.js';

afterEach(cleanup);

it('shows slow figures only when that particular measure has enough samples', () => {
  const columns = aiModelColumns({ translate: key => key });
  const row = {
    agentId: 'agent', provider: null, model: null, runs: 100, failedRuns: 0, retries: null,
    usage: { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null },
    firstReplyP50Ms: 100, firstReplyP95Ms: 200, waitedP50Ms: 300, waitedP95Ms: 400,
    firstReplySamples: 2, waitedSamples: 20,
  };
  const slow = columns.find(column => column.label === 'First text, slow');
  expect(slow?.value(row)).toBeNull();
  expect(slow?.muted?.(row)).toBe('At least 20 samples are needed.');
  expect(columns.find(column => column.label === 'Wait, slow')?.value(row)).toBe(400);
});

it('weights each processor average by its measured samples', () => {
  const bucket = { bucketStart: 0, bucketMs: 1000, role: 'main' as const, samples: 10,
    rssAverage: null, rssMax: null, heapUsedAverage: null, heapUsedMax: null, cpuCoresMax: null };
  expect(memoryByRole([
    { ...bucket, cpuCoresAverage: 0, cpuSamples: 1 },
    { ...bucket, bucketStart: 1000, cpuCoresAverage: 1, cpuSamples: 9 },
  ])[0]?.cpuAverage).toBe(90);
});

it('formats default card figures with the table scale for their unit', () => {
  const { Card } = pageSlots();
  render(<Card title="Duration" figure={{ value: 1500, unit: 'ms' }} />);
  expect(screen.getByText('1.5 s')).toBeDefined();
});
