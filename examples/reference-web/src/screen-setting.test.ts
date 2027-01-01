import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createScreenSetting } from './screen-setting.js';

it('restores both setting values from the daemon data directory', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'screens-'));
  try {
    const start = (defaultEnabled = false) => createScreenSetting({ dataDir, defaultEnabled });
    expect(start().read().enabled).toBe(false);
    for (const enabled of [true, false]) {
      const { tool } = start();
      await tool.handler({ input: { enabled } } as Parameters<typeof tool.handler>[0]);
      expect.soft(start(!enabled).read().enabled).toBe(enabled);
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it('uses the host default only for an unset preference', () => {
  const storage = { read: () => undefined, write: () => {} };
  expect(createScreenSetting({ storage, defaultEnabled: true }).read().enabled).toBe(true);
});
