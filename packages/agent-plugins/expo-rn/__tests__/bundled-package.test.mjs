import assert from 'node:assert/strict';
import test from 'node:test';
import { testBundledPackage } from '../../__tests__/test-bundled-skill-plugin.mjs';

const bundle = testBundledPackage({ url: import.meta.url, name: 'expo-rn', version: '0.1.0' });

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

test('Expo routes first-time account and device setup to the bundled onboarding skill', async () => {
  const { manifest, names, router, read } = await bundle();
  assert.deepEqual(manifest.extensions.jini.provides, ['expo-rn', 'expo-onboarding']);
  assert.ok(names.includes('expo-onboarding'));
  assert.ok(router.includes('- First Expo account, Expo Go sign-in or first phone preview — `expo-onboarding`'));
  const overview = await read('skills/expo-overview/SKILL.md');
  assert.ok(overview.includes('- `expo-onboarding` — understand Expo and Expo Services, create an Expo account, sign in, and open a project in Expo Go'));
});
