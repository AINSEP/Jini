import assert from 'node:assert/strict';
import { test } from 'node:test';
import tracker from '../tracker.mjs';
import feed from '../feed.mjs';
import parseFeed from '../parse-feed.mjs';

test('distinguishes confirmed submission from uncertain status and extracts posting links', () => {
  const result = tracker.invoke({ input: { markdown: [
    '```', '| Company | Role | Status |', '| --- | --- | --- |', '| Example | Hidden | New |', '```',
    '| Employer | Position | Status |', '| --- | --- | --- |',
    '| Example | [Engineer](https://work.example.org/job) | Submitted on Dec 19 |',
    '| Example | UX \\| Design | Submitted (maybe) |', '| only one |',
  ].join('\n') } });
  assert.equal(result.ignored, 1);
  assert.deepEqual(result.rows.map(({ input }) => input), [
    { typeId: 'job-application', title: 'Engineer · Example', fields: { company: 'Example', role: 'Engineer' },
      sourceUrl: 'https://work.example.org/job', status: 'submitted', evidence: 'Markdown tracker: Submitted on Dec 19' },
    { typeId: 'job-application', title: 'UX | Design · Example', fields: { company: 'Example', role: 'UX | Design' },
      sourceUrl: null, status: 'waiting-on-you' },
  ]);
});

test('retains skip reason and optional CSV fields', () => {
  const { rows, ignored } = tracker.invoke({ input: { csvRows: [
    ['Company', 'Role', 'Status', 'Salary'], [' A ', 'Developer', 'Skipped: travel', '$100'], ['', 'Writer', 'New', ''],
  ] } });
  assert.equal(ignored, 1);
  assert.deepEqual(rows[0], {
    line: 2, trackerStatus: 'Skipped: travel',
    input: { typeId: 'job-application', title: 'Developer · A', fields: { company: 'A', role: 'Developer', pay: '$100' },
      sourceUrl: null, status: 'skipped', reason: 'Skipped: travel' },
  });
});

const url = 'https://boards-api.greenhouse.io/v1/boards/example/jobs';
const jobs = { jobs: [
  { id: 1, title: 'Design', updated_at: '2026-12-17', absolute_url: 'https://example.org/1' },
  { id: 2, title: 'Engineering', updated_at: '2026-12-18', absolute_url: 'https://example.org/2', location: { name: 'Remote' } },
] };
const items = [
  { key: '2', text: 'Engineering (Remote) — https://example.org/2' },
  { key: '1', text: 'Design (location unspecified) — https://example.org/1' },
];

test('normalizes parsed and fetched postings in descending update order', async () => {
  assert.deepEqual(parseFeed.invoke({ input: { url, text: JSON.stringify(jobs) } }), { items });
  const capabilities = { http: { async fetch(input) {
    assert.deepEqual(input, { url });
    return Response.json(jobs);
  } } };
  assert.deepEqual(await feed.invoke({ input: { board: 'example' }, capabilities }), { url, items });
});

test('rejects a feed on an unrelated origin and postings without HTTPS links', () => {
  assert.throws(() => parseFeed.invoke({ input: { url: 'https://other.example.org/v1/boards/example/jobs', text: '{}' } }), /public job board/);
  const text = JSON.stringify({ jobs: [{ ...jobs.jobs[0], absolute_url: 'http://example.org/1' }] });
  assert.throws(() => parseFeed.invoke({ input: { url, text } }), /invalid posting/);
});
