import assert from 'node:assert/strict';
import { test } from 'vitest';
import { readSubmissionEvidence } from '../submission-evidence.js';

test('BUG J-B02: rejects array provenance in otherwise valid evidence', () => {
  const value = { version: 1, schemaHash: 'a'.repeat(64), capturedAt: '2026-11-01T00:00:00Z', source: ['native'], fields: [], consent: [] };
  assert.throws(() => readSubmissionEvidence({ value }), { name: 'TypeError', message: 'Invalid form submission evidence provenance.' });
});
