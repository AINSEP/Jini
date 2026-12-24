import { expect, it, vi } from 'vitest';
import { createFatalCrashReporter } from '../fatal.js';

vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(),
  // What a read-only disk answers: the recursive call loses the reason, the plain one gives it.
  mkdirSync: (_path: string, options: { recursive?: boolean }) => {
    throw Object.assign(new Error('refused'), { code: options.recursive ? 'ENOENT' : 'EROFS' });
  },
}));

it('names a read-only disk when a crash cannot be saved there', () => {
  const fatal = createFatalCrashReporter({
    path: '/made-up/trace.sqlite', tags: { app: 'test', scenario: 'unit', commit: 'one' }, errorText: 'redacted', secrets: [],
  });
  const crash = {
    kind: 'process_crash', crashId: 'c1', at: 1_000, role: 'main', launchId: null, appVersion: null, reason: null, exitCode: null,
  } as const;
  expect(fatal!.reportFatal({ crash, error: new Error('boom') })).toEqual({ saved: false, errorCode: 'EROFS' });
});
