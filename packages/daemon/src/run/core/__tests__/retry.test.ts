import { describe, expect, it } from 'vitest';
import { resumableFromProcessExit } from '../retry.js';

describe('resumableFromProcessExit', () => {
  it('returns true for a signal-terminated process', () => {
    expect(resumableFromProcessExit({ code: null, signal: 'SIGKILL' })).toBe(true);
  });

  it('returns false for a plain non-zero exit code', () => {
    expect(resumableFromProcessExit({ code: 1, signal: null })).toBe(false);
  });

  it('returns false for an ambiguous code-0/no-signal outcome', () => {
    expect(resumableFromProcessExit({ code: 0, signal: null })).toBe(false);
  });

  it('userVisibleOutputSeen suppresses an otherwise-retryable signal kill', () => {
    expect(resumableFromProcessExit({ code: null, signal: 'SIGKILL' }, { sideEffects: { userVisibleOutputSeen: true, toolCallSeen: false } })).toBe(false);
  });

  it('toolCallSeen suppresses an otherwise-retryable signal kill', () => {
    expect(resumableFromProcessExit({ code: null, signal: 'SIGKILL' }, { sideEffects: { userVisibleOutputSeen: false, toolCallSeen: true } })).toBe(false);
  });

  it('a signal kill with no observed side effects stays retryable when sideEffects is explicitly all-false', () => {
    expect(resumableFromProcessExit({ code: null, signal: 'SIGKILL' }, { sideEffects: { userVisibleOutputSeen: false, toolCallSeen: false } })).toBe(true);
  });
});

it.each([
  [null, 'SIGTERM', true], [1, 'SIGKILL', true], [127, null, false], [null, null, false],
] as const)('preserves process-exit classification for code %s and signal %s', (code, signal, resumable) => {
  expect(resumableFromProcessExit({ code, signal })).toBe(resumable);
});
