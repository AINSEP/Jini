import assert from 'node:assert/strict';
import test from 'node:test';
import { testBundledPackage } from '../../__tests__/test-bundled-skill-plugin.mjs';

const bundle = testBundledPackage({ url: import.meta.url, name: 'software-engineering', version: '0.4.0' });

test('the always-on core keeps the portable Orc-BASH slot and no platform activation keywords', async () => {
  const { manifest, names, router, read } = await bundle();
  assert.doesNotMatch(manifest.keywords.join(' '), /\b(?:react|expo)\b/i);
  assert.match(router, /check the codebase and maintained libraries/);
  assert.doesNotMatch(await read('skills/orc-bash/SKILL.md'), /\b(?:react|expo)\b/i);
  for (const name of ['orc-bash', 'test-design', 'spec-writing', 'role-programmer']) assert.ok(names.includes(name), name);
  assert.ok(!names.some(name => /^(expo-|eas-|vercel-|jini-)/.test(name)));
});
