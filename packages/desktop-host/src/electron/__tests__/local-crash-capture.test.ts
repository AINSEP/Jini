import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { FatalCrashReporter } from '@jini-ai/core/contracts/observability-module';
import { startElectronLocalCrashCapture } from '../local-crash-capture.js';

it('imports only crash metadata locally and retains a report until the store accepts it', () => {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-crash-'));
  try {
    const reports = join(directory, 'completed');
    mkdirSync(reports);
    const filename = join(reports, '57491d9e-ec7c-4ed0-a3f6-6026a657831d.dmp');
    writeFileSync(filename, 'process memory');
    const unrelated = join(reports, 'other.dmp');
    writeFileSync(unrelated, 'unrelated data');
    const reportFatal = vi.fn<FatalCrashReporter['reportFatal']>()
      .mockReturnValueOnce({ saved: false, errorCode: 'ENOSPC' })
      .mockReturnValueOnce({ saved: true });
    const start = vi.fn();
    const onFailure = vi.fn();
    const capture = { directory, start, onFailure, fatal: { reportFatal } };

    startElectronLocalCrashCapture(capture);
    expect(existsSync(filename)).toBe(true);
    startElectronLocalCrashCapture(capture);
    expect(existsSync(filename)).toBe(false);
    expect(existsSync(unrelated)).toBe(true);
    expect(reportFatal.mock.calls).toHaveLength(2);
    expect(reportFatal.mock.calls[0]).toEqual(reportFatal.mock.calls[1]);
    expect(reportFatal).toHaveBeenCalledWith({
      crash: {
        crashId: 'native-57491d9e-ec7c-4ed0-a3f6-6026a657831d', kind: 'process_crash',
        at: expect.any(Number), role: 'desktop-native', launchId: null, appVersion: null,
        reason: 'native-crash', exitCode: null,
      },
    });
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(start.mock.calls).toEqual([[{ uploadToServer: false }], [{ uploadToServer: false }]]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
