import assert from 'node:assert/strict';
import test from 'node:test';
import { reportCitations } from '../ai-citations.mjs';

const siteUrl = 'https://example.com';
const noCitation = { engine: 'Answer engine', query: 'What should I read?', sources: [] };
const baseline = {
  observedAt: '2026-01-01T00:00:00Z',
  observations: [
    { ...noCitation, sources: ['https://example.com/old'] },
    { ...noCitation, query: 'Missing this time', sources: ['https://example.com/unobserved'] },
  ],
};
const current = {
  observedAt: '2026-02-01T00:00:00Z',
  observations: [{
    ...noCitation, sources: ['https://example.com/new#top', 'https://example.com/new', 'https://other.example/elsewhere'],
  }, { ...noCitation, engine: 'Another engine', sources: ['https://example.com/new'] }],
};

test('groups citations by page and engine and compares matching observations only', () => {
  const report = reportCitations({ siteUrl, current, baseline });
  assert.equal(report.observedQueries, 2);
  assert.equal(report.comparableQueries, 1);
  assert.deepEqual(report.pages, [{
    url: 'https://example.com/new',
    byEngine: [{ engine: 'Answer engine', count: 1 }, { engine: 'Another engine', count: 1 }],
  }]);
  assert.deepEqual(report.changes, [{
    engine: noCitation.engine, query: noCitation.query,
    gained: ['https://example.com/new'], lost: ['https://example.com/old'],
  }]);
});

test('reports an observed empty result as a loss and leaves an unobserved query alone', () => {
  const report = reportCitations({ siteUrl, baseline, current: { ...current, observations: [noCitation] } });
  assert.deepEqual(report.pages, []);
  assert.deepEqual(report.changes, [{
    engine: noCitation.engine, query: noCitation.query, gained: [], lost: ['https://example.com/old'],
  }]);
});

test('requires chronological snapshots and rejects duplicate observations', () => {
  assert.throws(() => reportCitations({ siteUrl, baseline: current, current: baseline }), /must precede/);
  assert.throws(() => reportCitations({
    siteUrl, current: { ...current, observations: [noCitation, noCitation] },
  }), /Duplicate engine and query/);
});
