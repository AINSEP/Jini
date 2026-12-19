import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { PLUGIN_UI_LAYER_ORDER, PLUGIN_UI_LAYERS } from '../core/plugin-ui/layers.js';

// The canonical order lives in @jini-ai/ui. Its source stylesheet is read directly so this check
// does not depend on a built copy of that package.
test('the layer order matches the canonical @jini-ai/ui stylesheet', async () => {
  const sheet = await readFile(new URL('../../../ui/src/styles/plugin-layers.css', import.meta.url), 'utf8');
  const statements = sheet.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  expect(statements).toBe(PLUGIN_UI_LAYER_ORDER);
  expect(PLUGIN_UI_LAYER_ORDER).toBe(`@layer ${PLUGIN_UI_LAYERS.join(', ')};`);
});
