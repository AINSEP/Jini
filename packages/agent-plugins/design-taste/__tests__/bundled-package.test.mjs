import assert from 'node:assert/strict';
import test from 'node:test';
import { testBundledPackage } from '../../__tests__/test-bundled-skill-plugin.mjs';

const bundle = testBundledPackage({ url: import.meta.url, name: 'design-taste', version: '0.1.0' });

test('taste is opt-in and treats the UI/UX plugin as baseline', async () => {
  const { manifest, names, router } = await bundle();
  assert.deepEqual(manifest.extensions.jini.companions, ['ui-ux-design']);
  assert.match(router, /only when the user asks for a style or taste direction/i);
  assert.match(router, /remains the baseline design guidance/);
  assert.equal(names.length, 15);
});
