import assert from 'node:assert/strict';
import test from 'node:test';
import { validateKnowledgeSitemap } from '../knowledge-sitemap.mjs';

const sitemap = {
  version: 1,
  graph: {
    version: 1,
    entities: [{ id: 'brand', kind: 'brand', name: 'Example', canonicalUrl: 'https://example.com/' }],
    relationships: [],
  },
  answers: [{ id: 'docs', entityId: 'brand', question: 'Where are the docs?', answer: 'Read the guide.', url: 'https://example.com/guide#docs' }],
  authorityClaims: [{ entityId: 'brand', claim: 'Maintains the guide', sourceUrl: 'https://example.com/about' }],
};

test('preserves answer and claim evidence in the normalized sitemap', () => {
  assert.deepEqual(validateKnowledgeSitemap(sitemap), { ...sitemap, crawlerVariants: [] });
  const crawlerVariants = [{ audience: 'search', url: 'https://example.com/sitemap.json' }];
  assert.deepEqual(validateKnowledgeSitemap({ ...sitemap, crawlerVariants }).crawlerVariants, crawlerVariants);
});

test('requires a section anchor and an existing subject for each claim', () => {
  assert.throws(() => validateKnowledgeSitemap({
    ...sitemap, answers: [{ ...sitemap.answers[0], url: 'https://example.com/guide' }],
  }), /Missing answer anchor: docs/);
  assert.throws(() => validateKnowledgeSitemap({
    ...sitemap, authorityClaims: [{ ...sitemap.authorityClaims[0], entityId: 'unknown' }],
  }), /Unknown entity ID: unknown/);
});
