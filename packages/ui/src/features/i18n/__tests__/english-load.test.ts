import { expect, it, vi } from 'vitest';

vi.mock('../dictionaries/settings-dialog.es.js', () => {
  throw new Error('English fallback must work without Spanish');
});

it('loads readable English without loading another locale', async () => {
  const { settingsDialogFallback } = await import('../dictionaries/load.js');
  expect(settingsDialogFallback.en['notifications.sound.ding']).toBe('Ding');
});
