import { expect, it } from 'vitest';
import type { AiRunRow } from '@jini-ai/core/contracts/observability-module';
import { runResult } from '../columns-lists.js';

const run: AiRunRow = {
  runId: 'run', traceId: 'trace', launchId: null, agentId: 'agent', provider: null, model: null,
  startedAt: 1, endedAt: 2, outcome: 'succeeded', toolCalls: 2, toolErrors: 0, turns: 1,
  waitedMs: null, firstReplyMs: null, retries: null, usage: null, errorCode: null,
};

it('displays failed tools on a successful reply while preserving the terminal outcome', () => {
  const translate = (key: string) => key;
  expect(runResult(run, translate)).toBe('succeeded');
  expect(runResult({ ...run, toolErrors: 1 }, translate)).toBe('succeeded · Failed tool calls');
  expect(runResult({ ...run, toolErrors: 1, outcome: 'failed' }, translate)).toBe('failed');
});
