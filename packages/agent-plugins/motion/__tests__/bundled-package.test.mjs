import assert from 'node:assert/strict';
import test from 'node:test';
import { testBundledPackage } from '../../__tests__/test-bundled-skill-plugin.mjs';

const bundle = testBundledPackage({ url: import.meta.url, name: 'motion', version: '0.1.0' });
const upstreamSkills = [
  'animate', 'animation-performance', 'animation-vocabulary', 'apple-design', 'choreograph',
  'find-animation-opportunities', 'gestures', 'improve-animations', 'interrupt-ui',
  'pick-ui-library', 'remove-animations', 'review-animations',
];

test('ships the router and all 12 craft skills', async () => {
  const { names, router } = await bundle();
  assert.deepEqual(names.sort(), [...upstreamSkills, 'motion'].sort());
  for (const name of upstreamSkills) assert.ok(router.includes('`' + name + '`'), name);
});

test('suggests the animation and design companions', async () => {
  const { manifest } = await bundle();
  assert.deepEqual(manifest.extensions.jini.companions, ['kuinetic', 'ui-ux-design']);
});

test('checks for kUInetic first and prefers CSS and WAAPI before a JS library', async () => {
  const { router } = await bundle();
  assert.match(router, /^1\. Always check for kUInetic[^\n]+Load `kuinetic-animation` from the `kuinetic` plugin when available\.[^\n]*\n2\. Use, compose, or extend kUInetic[^\n]+Fall back to native CSS, then WAAPI[^\n]*\n3\. Use a JavaScript animation library only when the preceding options cannot cover the behavior/m);
  assert.match(router, /When `kuinetic-animation` is available, follow its house rules[^\n]+Use the craft skills for decisions the house skill leaves open/);
});

test('routes React Native and Expo, including animate-expo references, to expo-animation', async () => {
  const { router } = await bundle();
  assert.match(router, /For React Native or Expo, use `expo-animation` in the `expo-rn` plugin when enabled/);
  assert.match(router, /Route any `animate-expo` reference in the shipped skills to `expo-animation`/);
});

test('pins the source and MIT license for all 12 upstream skills', async () => {
  const { read } = await bundle();
  const { skills, upstreams } = JSON.parse(await read('sources.json'));
  const repo = 'https://github.com/emilkowalski/skills';
  const sha = '8191efe18fc813cc77854c0b7dc10960d18130fa';
  assert.deepEqual(upstreams.map(({ repo, sha, license }) => ({ repo, sha, license })), [{ repo, sha, license: 'MIT' }]);
  for (const name of upstreamSkills) {
    assert.equal(skills[name].origin, 'upstream', name);
    assert.equal(skills[name].source_path, `${repo}@${sha}:skills/${name}`, name);
  }
});
