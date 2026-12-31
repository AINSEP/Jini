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

it('uses screens once for display and collection and reserves sensitive cards', async () => {
  const engine = { id: 'sample', version: '1', instructions: '', Screen: () => null };
  const registry = createScreenRegistry({ entries: [{ ...engine, load: async () => engine }] });
  const guide = await screenRunInstructions({ enabled: true, registry });
  expect.soft(guide).toContain('Use a screen for anything you want to show or collect, including tables, charts, forms and choices.');
  expect.soft(guide).toContain('Do not also call a card tool to draw the same thing.');
  expect.soft(guide).toContain('Never replace approval cards (delete, pay, send money) or cards that take a key or password.');
  expect.soft(guide).toContain('A screen must never ask for a key, password or payment approval.');
});
