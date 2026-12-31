import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { assertNoConsumerNames } from '../../../../scripts/lib/assert-no-consumer-names.mjs';

// Moved from the CMS host (content/agent-plugins/meilisearch). Plugin-local: the folder walk below is what
// the assembler ships (tests excluded); the packed archive is covered by Jini's
// standalone-agent-plugin integration test. The CMS host's credential-card and tool-discovery tests stay
// with the host (they exercise the CMS host's parsers and tool catalog).
const root = path.resolve(import.meta.dirname, '..');
// Frozen identifiers: the saved credential label is persisted in operators' vaults (plan §4.3).
const FROZEN_LABEL = 'Search — Meilisearch';

/** Every file this plugin ships, as forward-slash paths relative to the plugin root. */
async function shippedFiles() {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries.filter(entry => entry.isFile())
    .map(entry => path.relative(root, path.join(entry.parentPath ?? entry.path, entry.name)).split(path.sep).join('/'))
    .filter(file => !file.split('/').includes('__tests__')).sort();
}

test('the payload ships the search provider its contribution file names', async () => {
  const files = await shippedFiles();
  const contribution = JSON.parse(await readFile(path.join(root, 'jini-search-providers.json'), 'utf8'));
  assert.deepEqual(contribution.providers.map(provider => provider.module), ['providers/meilisearch.mjs']);
  assert.ok(files.includes('providers/meilisearch.mjs'));
  assert.ok(files.includes('skills/meilisearch/SKILL.md'));
});

test('the credential card keeps its frozen label and the portable skill defers to the host label', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'plugin.json'), 'utf8'));
  const [card] = manifest.extensions.jini.credentialCards;
  assert.equal(card.label, FROZEN_LABEL);
  assert.equal(card.ownedApiLabel, FROZEN_LABEL);
  const skill = await readFile(path.join(root, 'skills/meilisearch/SKILL.md'), 'utf8');
  assert.match(skill, /search credential under the host-owned label/);
  assertNoConsumerNames(skill);
  assert.match(skill, /PUBLIC|public content only/i);
});

test('the shipped text is host-neutral apart from frozen identifiers, and keeps the publisher id', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'plugin.json'), 'utf8'));
  assert.equal(manifest.extensions.jini.id, 'jini/meilisearch');
  assertNoConsumerNames(manifest.description);
  for (const file of (await shippedFiles()).filter(name => /\.(md|mjs)$/.test(name))) {
    const text = (await readFile(path.join(root, file), 'utf8')).replaceAll(FROZEN_LABEL, '');
    assertNoConsumerNames(text, file);
  }
});
