import assert from 'node:assert/strict';
import test from 'node:test';
import { compareSitemapTopology } from '../sitemap-topology.mjs';

const snapshots = {
  referenceUrls: ['https://example.com/', 'https://example.com/docs/', 'https://example.com/guide?view=1'],
  comparisonUrls: ['https://example.net/', 'https://example.net/docs#start', 'https://example.net/docs/', 'https://example.net/about'],
};

test('compares distinct non-root paths and applies both review thresholds', () => {
  const result = compareSitemapTopology({ ...snapshots, minSharedPaths: 1, minReferenceCoverage: 0.5 });
  assert.deepEqual(result, {
    referenceHostname: 'example.com', comparisonHostname: 'example.net', referencePathCount: 2,
    comparisonPathCount: 2, sharedPathCount: 1, sharedPaths: ['/docs'], referenceCoverage: 0.5,
    comparisonCoverage: 0.5, reviewSuggested: true,
  });
  assert.equal(compareSitemapTopology(snapshots).reviewSuggested, false);
  assert.equal(compareSitemapTopology({ ...snapshots, minSharedPaths: 1 }).reviewSuggested, false);
});

test('rejects snapshots with mixed or identical hosts', () => {
  assert.throws(() => compareSitemapTopology({
    ...snapshots, comparisonUrls: [...snapshots.comparisonUrls, 'https://example.org/docs'],
  }), /one hostname/);
  assert.throws(() => compareSitemapTopology({
    ...snapshots, comparisonUrls: snapshots.referenceUrls,
  }), /different sitemap hostnames/);
});
