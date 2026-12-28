import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { mountCitationDashboard } from '../ui/citations.mjs';

test('renders cited pages and changes and replaces them when a new report arrives', () => {
  const { window } = new JSDOM('<section></section>');
  const root = window.document.querySelector('section');
  const report = {
    hostname: 'example.com', observedAt: '2026-02-01T00:00:00Z',
    baselineAt: '2026-01-01T00:00:00Z', observedQueries: 1, comparableQueries: 1,
    pages: [{ url: 'https://example.com/guide', byEngine: [{ engine: 'Example engine', count: 1 }] }],
    changes: [{ engine: 'Example engine', query: 'Where is the guide?', gained: ['https://example.com/guide'], lost: [] }],
  };
  mountCitationDashboard(root, report);
  assert.equal(root.querySelector('tbody th').textContent, 'https://example.com/guide');
  assert.equal(root.querySelector('tbody td').textContent, 'Example engine (1)');
  assert.match(root.textContent, /Gained: https:\/\/example\.com\/guide/);

  mountCitationDashboard(root, { ...report, pages: [], changes: [], comparableQueries: 0 });
  assert.equal(root.querySelector('table'), null);
  assert.match(root.textContent, /No pages were cited/);
  assert.match(root.textContent, /No matching baseline observations/);
  window.close();
});
