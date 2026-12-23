import assert from 'node:assert/strict';
import test from 'node:test';
import { testBundledPackage } from '../../__tests__/test-bundled-skill-plugin.mjs';

const bundle = testBundledPackage({ url: import.meta.url, name: 'expo-rn', version: '0.1.5' });

test('Expo stands alone and defaults to iOS, with Android supported', async () => {
  const { manifest, names, router } = await bundle();
  assert.equal(manifest.extensions.jini.requires, undefined);
  assert.equal(manifest.extensions.jini.companions, undefined);
  assert.match(router, /default device guidance to iOS/i);
  for (const text of ['Expo Go on an iPhone', 'development build on an iPhone', 'iOS Simulator', 'Android is supported but secondary']) {
    assert.ok(router.includes(text), text);
  }
  for (const name of ['eas-app-stores', 'eas-update', 'expo-module', 'vercel-react-native-skills']) assert.ok(names.includes(name), name);
  assert.ok(!names.includes('vercel-react-best-practices'));
});

test('the saved-image example waits for the file write', async () => {
  const { read } = await bundle();
  const guide = await read('skills/expo-native-ui/references/media.md');
  assert.match(guide, /await f\.write\(bytes\)/);
  assert.doesNotMatch(guide, /^\s*f\.write\(/m);
});
