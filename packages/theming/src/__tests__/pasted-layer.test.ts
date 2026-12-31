import { expect, it } from 'vitest';
import { createAppearance } from '../server/index.js';
import { css, memoryStore, themeOptions, uploadWithFont } from './fixtures.js';

it('distinguishes a pasted CSS layer from a package after another save and reload', async () => {
  const store = memoryStore();
  const service = createAppearance(store, themeOptions);
  await service.importTheme({ css });
  await service.importTheme({ package: uploadWithFont() });
  await service.set({ mode: 'dark' });
  const { imported } = await createAppearance(store, themeOptions).get();
  expect(imported[0]).toHaveProperty('layer', true);
  expect(imported[1]).not.toHaveProperty('layer');
});
