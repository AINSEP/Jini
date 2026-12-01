// @vitest-environment node
import { expect, expectTypeOf, it } from 'vitest';
import * as core from '@jini-ai/core/fetch';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type * as legacy from '../index.js';

it('loads through the canonical core cache without private UI shims', async () => {
  // Package entries must resolve the canonical owner without passing through dead shims.
  const directory = path.resolve(__dirname, '..');
  expect(existsSync(path.join(directory, 'cache.ts'))).toBe(false);
  expect(existsSync(path.join(directory, 'types.ts'))).toBe(false);
  const cache = new core.FetchQueryCache({ clock: { nowMs: () => 0 }, scheduler: { schedule: () => 0, cancel: () => {} } });
  try {
    const key: core.QueryKey = ['compatibility', 1];
    const entry = cache.entry({ key });
    await expect(cache.load({ entry, fetch: async () => 'shared value', staleTime: 0 })).resolves.toBe('shared value');
    expect(entry.state.data).toBe('shared value');
  } finally {
    cache.dispose();
  }
});

it('retains the default entry environment alias for existing hosts', () => {
  expectTypeOf<legacy.FetchQueryEnvironmentPort>().toEqualTypeOf<core.FetchQueryEnvironmentPort>();
});
