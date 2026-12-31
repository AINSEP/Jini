import { expect, it, vi } from 'vitest';
import { createScreenRegistry, screenRunInstructions } from '../screens.js';

it('does not enter the optional import when disabled, even after a previous enabled run', async () => {
  const load = vi.fn(async () => ({ id: 'sample', version: '1', instructions: 'Guide', Screen: () => null }));
  const registry = createScreenRegistry({ entries: [{ id: 'sample', version: '1', load }] });
  const run = (enabled: boolean) => screenRunInstructions({ registry, enabled });
  expect(await run(false)).toBe('');
  expect(load).not.toHaveBeenCalled();
  expect(await run(true)).toContain('```screen sample@1');
  expect(await run(false)).toBe('');
  expect(await run(true)).toContain('Guide');
  expect(load).toHaveBeenCalledTimes(1);
});
