import assert from 'node:assert/strict';
import test from 'node:test';
import { testBundledPackage } from '../../__tests__/test-bundled-skill-plugin.mjs';

const bundle = testBundledPackage({ url: import.meta.url, name: 'design-taste', version: '0.2.0' });

test('taste is opt-in and treats the UI/UX plugin as baseline', async () => {
  const { manifest, names, router } = await bundle();
  assert.deepEqual(manifest.extensions.jini.companions, ['ui-ux-design']);
  assert.match(router, /only when the user asks for a style or taste direction/i);
  assert.match(router, /remains the baseline design guidance/);
  assert.equal(names.length, 16);
});

test('ships the pinned nano-banana-parallax skill with its scripts', async () => {
  const { names, router, read } = await bundle();
  assert.ok(names.includes('nano-banana-parallax'));
  assert.match(router, /^- Execution:.*`nano-banana-parallax`/m);
  const record = JSON.parse(await read('sources.json')).skills['nano-banana-parallax'];
  assert.equal(record.origin, 'upstream');
  assert.equal(record.rewrites, 0);
  assert.equal(record.source_path, 'https://github.com/google-gemini/demolab@482f4ef68d6faf4daca4443aca7a63d073f8f21d:skills/nano-banana-parallax');
  for (const file of ['SKILL.md', 'references/prompt-recipes.md', 'scripts/layer_pipeline.mjs', 'scripts/qa_capture.mjs', 'scripts/package.json', 'scripts/package-lock.json']) {
    assert.ok((await read(`skills/nano-banana-parallax/${file}`)).length > 0, file);
  }
});
