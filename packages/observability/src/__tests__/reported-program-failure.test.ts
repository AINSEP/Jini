import { describe, expect, it } from 'vitest';
import { describeReportedError } from '../observability/errors.js';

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

  it('adds nothing for an ordinary error', () => {
    expect(Object.keys(describeReportedError({ error: new Error('boom') }))).toEqual(['type', 'message', 'stack']);
  });
});
