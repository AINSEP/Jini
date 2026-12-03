import { expect, test, vi } from 'vitest';
import { pseudonymousUserId, reportNestedFailure, toolCallLabel, withToolCallObservability, ToolExecutionFailure } from '../observability.js';
import type { ToolExecutor } from "../../tool-executor-types.js";
import type { Principal } from '@jini-ai/core';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';

test.each(['', 'a'.repeat(129), 'person@example.org'])('replaces unsafe principal id %s', id => {
  expect(pseudonymousUserId({ principal: { id } as Principal })).toBe('unidentified');
});

test('an absent registration answer permits a safe id, while an explicit refusal hides it', () => {
  expect(toolCallLabel({ toolId: 'pages.list' }, {})).toBe('pages.list');
  expect(toolCallLabel({ toolId: 'pages.list' }, { isRegisteredTool: () => false })).toBe('unregistered');
});

test('missing failure text reports the stable status and execute forwards cancellation and surface ports', async () => {
  const result = { executionId: 'e', status: 'failed' as const };
  const execute = vi.fn(async () => result);
  const inner: ToolExecutor = { execute, resumeConfirmation: () => {}, cancel: () => {}, getAuditRecord: () => null };
  const { reporter, reports } = createRecordingReporter({ ids: ['ERR-0001-0000-0000-0000'], iso: '2026-11-25T00:00:00.000Z' });
  const end = vi.fn();
  const wrapped = withToolCallObservability({ inner, reporter, observability: {
    trackOperation: () => ({ run: work => work(), end }),
  } });
  const input = { principal: { id: 'owner' } as Principal, run: { id: 'r' }, toolId: 'pages.list', input: { page: 1 } };
  const signal = new AbortController().signal;
  const emitSurface = vi.fn();
  expect(await wrapped.execute(input, { signal, emitSurface })).toStrictEqual({
    executionId: 'e', status: 'failed', errorId: 'ERR-0001-0000-0000-0000',
  });
  expect(result).toStrictEqual({ executionId: 'e', status: 'failed' });
  expect(execute).toHaveBeenCalledWith(input, { signal, emitSurface });
  expect(reports).toHaveLength(1);
  const error = reports[0]!.error as Error;
  expect(error).toBeInstanceOf(ToolExecutionFailure);
  expect(error.message).toBe('failed');
  expect(end).toHaveBeenCalledWith({ outcome: 'failed', failed: true, attributes: { 'tool.error_kind': 'internal' } });
});

test.each([
  { executionId: 'nested', status: 'completed' },
  { executionId: 'nested', status: 'denied' },
  { executionId: 'nested', status: 'confirmation-denied' },
  { executionId: 'nested', status: 'cancelled' },
  { executionId: 'nested', status: 'timed-out' },
  { executionId: 'nested', status: 'failed', errorKind: 'validation' },
] as const)('nested $status/$errorKind does not record an internal incident', result => {
  const rec = createRecordingReporter({ ids: [], iso: '2026-11-25T00:00:00.000Z' });
  const record = vi.fn(rec.reporter.record);
  reportNestedFailure({ reporter: { record }, result, attributes: { 'tool.id': 'pages.list' } });
  expect(record.mock.calls).toEqual([]);
  expect(rec.entries).toEqual([]);
  expect(rec.reports).toEqual([]);
});

test('an unstamped nested internal failure records the status fallback and execution identity', () => {
  const rec = createRecordingReporter({ ids: ['ERR-0001-0000-0000-0000'], iso: '2026-11-25T00:00:00.000Z' });
  const record = vi.fn(rec.reporter.record);
  reportNestedFailure({ reporter: { record }, result: { executionId: 'nested-1', status: 'failed' },
    attributes: { 'tool.id': 'pages.list', 'agent.run.id': 'run-7' } });
  expect(record.mock.calls).toEqual([[{
    error: new ToolExecutionFailure('failed'), step: 'Run nested tool', operation: 'tool.call',
  }, { attributes: { 'tool.id': 'pages.list', 'agent.run.id': 'run-7', 'tool.execution_id': 'nested-1', 'tool.error_kind': 'internal' } }]]);
  expect(record.mock.calls[0]![0].error).toBeInstanceOf(ToolExecutionFailure);
  expect(rec.reports.map(report => report.context.incidentId)).toEqual(['ERR-0001-0000-0000-0000']);
  expect(rec.entries.map(entry => entry.meta?.errorId)).toEqual(['ERR-0001-0000-0000-0000']);
});

test('a stamped nested failure reuses its incident id and preserves the redacted error words', () => {
  const rec = createRecordingReporter({ ids: [], iso: '2026-11-25T00:00:00.000Z' });
  const record = vi.fn(rec.reporter.record);
  const result = { executionId: 'nested-2', status: 'failed' as const, errorKind: 'internal' as const,
    error: 'Upstream unavailable', errorId: 'ERR-AAAA-BBBB-CCCC-DDDD' };
  reportNestedFailure({ reporter: { record }, result, attributes: { 'tool.id': 'pages.save' } });
  expect(record.mock.calls).toEqual([[{
    error: new ToolExecutionFailure('Upstream unavailable'), step: 'Run nested tool', operation: 'tool.call',
  }, { errorId: 'ERR-AAAA-BBBB-CCCC-DDDD', attributes: {
    'tool.id': 'pages.save', 'tool.execution_id': 'nested-2', 'tool.error_kind': 'internal',
  } }]]);
  expect(rec.reports.map(report => report.context.incidentId)).toEqual(['ERR-AAAA-BBBB-CCCC-DDDD']);
  expect(rec.entries.map(entry => entry.meta?.errorId)).toEqual(['ERR-AAAA-BBBB-CCCC-DDDD']);
  expect(result).toEqual({ executionId: 'nested-2', status: 'failed', errorKind: 'internal',
    error: 'Upstream unavailable', errorId: 'ERR-AAAA-BBBB-CCCC-DDDD' });
});

test('a failed nested reporter is contained after exactly one fully attributed recording attempt', () => {
  const record = vi.fn(() => { throw new Error('observer unavailable'); });
  expect(reportNestedFailure({ reporter: { record }, result: {
    executionId: 'nested-3', status: 'failed', error: 'Original failure',
  }, attributes: { 'tool.id': 'pages.save' } })).toBeUndefined();
  expect(record.mock.calls).toEqual([[{
    error: new ToolExecutionFailure('Original failure'), step: 'Run nested tool', operation: 'tool.call',
  }, { attributes: { 'tool.id': 'pages.save', 'tool.execution_id': 'nested-3', 'tool.error_kind': 'internal' } }]]);
});
