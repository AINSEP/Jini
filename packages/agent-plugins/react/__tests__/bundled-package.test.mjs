import assert from 'node:assert/strict';
import test from 'node:test';
import { testBundledPackage } from '../../__tests__/test-bundled-skill-plugin.mjs';

const bundle = testBundledPackage({ url: import.meta.url, name: 'react', version: '0.1.0' });

test('React routes web architecture and shared design without bundling mobile or UI skills', async () => {
  const { manifest, names, router, read } = await bundle();
  assert.match(router, /the `shadcn-ui` skill in the `shadcn-ui` plugin/);
  assert.match(await read('skills/frontend-react-orcbash/SKILL.md'), /the `hexagonal-architecture` skill in the `software-engineering` plugin/);
  assert.ok(names.includes('role-web-design') && names.includes('seo-geo') && names.includes('vercel-react-best-practices'));
  assert.ok(!names.some(name => /^(expo-|eas-|vercel-react-native-skills|shadcn-ui)/.test(name)));
  assert.equal(manifest.extensions.jini.requires, undefined);
});
