import { describe, expect, it } from 'vitest';
import type { ErrorReport } from '@jini-ai/core/contracts/observability';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { describeReportedError } from '../errors.js';
import { reportErrorOnce } from '../report-error.js';

describe('describeReportedError with a failed program', () => {
  it('keeps a redacted, bounded stderr tail with the exit code and signal', () => {
    const stderr = `${'noise\n'.repeat(1000)}password=hunter2secret\nfatal: disk full`;
    const error = Object.assign(new Error('tool exited with code 3.'), { stderr, exitCode: 3, signal: 'SIGKILL' });

    const described = describeReportedError({ error });

    expect(described).toMatchObject({ exitCode: 3, signal: 'SIGKILL' });
    expect(described.stderr).toHaveLength(2048);
    expect(described.stderr).toContain('fatal: disk full');
    expect(described.stderr).not.toContain('hunter2secret');
  });

  // What SQLite then saves is read back in the trace plugin's reported-errors test.
  it('still describes the program after the shared reporter has redacted the error and its cause', () => {
    const reports: ErrorReport[] = [];
    const observability = { ...createNoopObservabilityPort({}), reportError: (report: ErrorReport) => { reports.push(report); } };
    const secret = ['orchard', 'gate', 'seven'].join('-');
    const program = Object.assign(new Error('tool exited'), { stderr: `token ${secret}\nfatal: disk full`, exitCode: 3, signal: 'SIGKILL', env: { private: 'value' } });
    reportErrorOnce({ observability, error: new Error('build failed', { cause: program }), operation: 'build' }, { exactSecrets: [secret] });
    reportErrorOnce({ observability, error: program, operation: 'build' }, { exactSecrets: [secret] });

    const expected = { stderr: 'token [REDACTED:exact_secret]\nfatal: disk full', exitCode: 3, signal: 'SIGKILL' };
    expect((reports[0]?.error as Error).cause).toMatchObject(expected);
    expect(describeReportedError(reports[1]!)).toMatchObject(expected);
    expect(reports[1]?.error).not.toHaveProperty('env');
  });

  it('ignores program fields of the wrong kind and ones that throw when read', () => {
    const error = Object.assign(new Error('odd'), { stderr: Buffer.from('bytes'), signal: 'typed text' });
    Object.defineProperty(error, 'exitCode', { get() { throw new Error('unreadable'); } });
    expect(Object.keys(describeReportedError({ error }))).toEqual(['type', 'message', 'stack']);
  });

  it('adds nothing for an ordinary error', () => {
    expect(Object.keys(describeReportedError({ error: new Error('boom') }))).toEqual(['type', 'message', 'stack']);
  });
});
