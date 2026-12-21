import { expect, it, vi } from 'vitest';
import { openDefaultLocalTrace } from '../default.js';

vi.mock('node:module', async importOriginal => {
  const module = await importOriginal<typeof import('node:module')>();
  return {
    ...module,
    createRequire: (from: string) => (name: string) => {
      if (name === 'better-sqlite3') throw new Error('Simulated missing optional dependency');
      return module.createRequire(from)(name);
    },
  };
});

it('reports the unavailable driver once without failing startup', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(openDefaultLocalTrace({ appName: 'test', dataDir: '.' })).toBeUndefined();
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^OBSERVABILITY_SQLITE_UNAVAILABLE: .*better-sqlite3/));
  } finally { warn.mockRestore(); }
});
