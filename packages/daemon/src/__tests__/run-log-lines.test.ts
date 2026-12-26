import { expect, test } from 'vitest';
import { formatRunLogLine } from '../run-log-lines.js';

const unchanged = ({ text }: { text: string }) => text;
const run = { runId: 'run-17', agentId: 'agent-2', conversationId: 'conversation-8', resumeAttempted: true };
const probe = { ok: false, elapsedMs: 42, exitCode: 1, signal: null, stderrTail: 'startup\r\nfailed' };
const includeStderr = { includeStderr: true };
type ErrorEntry = Extract<Parameters<typeof formatRunLogLine>[0]['entry'], { kind: 'error' }>;

test('formats an end frame in host field order and preserves a zero exit code', () => {
  expect(formatRunLogLine({
    entry: { kind: 'end', ...run, payload: { status: 'succeeded', code: 0, signal: null, resumable: true } },
    redact: unchanged,
  })).toBe('run run-17 ended: succeeded (code=0, signal=none, resumable=true, agent=agent-2, conversation=conversation-8, resumeAttempted=true)');
});

test('applies the end and error defaults to partial payloads', () => {
  expect(formatRunLogLine({
    entry: { kind: 'end', ...run, resumeAttempted: false, payload: { code: null } },
    redact: unchanged,
  })).toBe('run run-17 ended: unknown (code=none, signal=none, resumable=false, agent=agent-2, conversation=conversation-8, resumeAttempted=false)');
  expect(formatRunLogLine({
    entry: { kind: 'error', runId: run.runId, payload: { message: 'spawn failed' } },
    redact: unchanged,
  })).toBe('run run-17 error: unknown: spawn failed');
});

test('includes only opted-in error stderr and redacts the unmodified multiline line', () => {
  const secret = 'credential first\r\nsecond';
  expect(formatRunLogLine({
    entry: {
      kind: 'error', runId: run.runId,
      payload: { message: 'spawn failed', error: { code: 'START_FAILED', message: 'failed', details: { stderrTail: `startup\r${secret}`, other: 'private' } } },
    },
    redact: ({ text }) => {
      expect(text).toBe(`run run-17 error: START_FAILED: spawn failed | startup\r${secret}`);
      return text.replace(secret, '[secret]');
    },
  }, includeStderr)).toBe('run run-17 error: START_FAILED: spawn failed | startup | [secret]');
});

test('omits error stderr by default', () => {
  expect(formatRunLogLine({
    entry: {
      kind: 'error', runId: run.runId,
      payload: { message: 'failed', error: { code: 'START_FAILED', message: 'failed', details: { stderrTail: 'private' } } },
    },
    redact: unchanged,
  })).toBe('run run-17 error: START_FAILED: failed');
});

test('ignores nonstring stderr and unrelated details', () => {
  const cases: NonNullable<ErrorEntry['payload']['error']>['details'][] = [
    undefined, null, 'private', [], {}, { stderrTail: 7 }, { stderrTail: { text: 'private' } }, { stderrTail: '' },
  ];
  for (const details of cases) {
    expect(formatRunLogLine({
      entry: {
        kind: 'error', runId: run.runId,
        payload: {
          message: 'failed',
          error: { code: 'START_FAILED', message: 'failed', ...(details === undefined ? {} : { details }) },
        },
      },
      redact: unchanged,
    }, includeStderr)).toBe('run run-17 error: START_FAILED: failed');
  }
});

test('reports successful preflight latency even when stderr is requested', () => {
  expect(formatRunLogLine({
    entry: { kind: 'probe', result: { ...probe, ok: true, exitCode: null } },
    redact: unchanged,
  }, includeStderr)).toBe('bridge preflight ok (42ms)');
});

test('reports failed preflight exit and signal, with an opt-in stderr tail', () => {
  expect(formatRunLogLine({
    entry: { kind: 'probe', result: probe },
    redact: unchanged,
  })).toBe('bridge preflight FAILED (exit=1, signal=null)');
  expect(formatRunLogLine({
    entry: { kind: 'probe', result: { ...probe, exitCode: null, signal: 'SIGTERM' } },
    redact: unchanged,
  }, includeStderr)).toBe('bridge preflight FAILED (exit=null, signal=SIGTERM): startup | failed');
});

test('folds line breaks and strips ANSI and controls from IDs', () => {
  expect(formatRunLogLine({
    entry: {
      kind: 'end', ...run, runId: 'id\r\n\u001b[31mred\u001b[0m\0',
      agentId: 'agent\u2028next\u007f', conversationId: 'conversation\nnext\t',
      payload: { code: null },
    },
    redact: unchanged,
  })).toBe('run id | red ended: unknown (code=none, signal=none, resumable=false, agent=agent | next, conversation=conversation | next, resumeAttempted=true)');
});

test('redacts the full line before enforcing the 2048-character cap', () => {
  const prefix = 'run run-17 error: unknown: ';
  const padding = 'x'.repeat(2048 - prefix.length - 1);
  expect(formatRunLogLine({
    entry: { kind: 'error', runId: run.runId, payload: { message: padding + 'sensitive' + 'y'.repeat(3000) } },
    redact: ({ text }) => text.replace('sensitive', '*'),
  })).toBe(prefix + padding + '*');
});

test('keeps a complete character when the log cap falls inside an emoji', () => {
  const prefix = 'run run-17 error: unknown: ';
  const padding = 'x'.repeat(2048 - prefix.length - 1);
  expect(formatRunLogLine({
    entry: { kind: 'error', runId: run.runId, payload: { message: padding + '🙂' } },
    redact: unchanged,
  })).toBe(prefix + padding);
});

test('fails closed if the redactor throws', () => {
  expect(formatRunLogLine({
    entry: { kind: 'error', runId: run.runId, payload: { message: 'private' } },
    redact: () => { throw new Error('private'); },
  })).toBe('[redacted]');
});
