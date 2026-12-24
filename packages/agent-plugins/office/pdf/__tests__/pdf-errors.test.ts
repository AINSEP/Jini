import assert from 'node:assert/strict';
import { test } from 'vitest';
import { describePdfError } from '../src/pdf/pdf-errors.js';

test('a coded error keeps its own message and shows only a real error id', () => {
  const coded = Object.assign(new Error('[CHANGED] The signing draft changed after the edit. Reload it and try again.'),
    { code: 'CHANGED', id: 'document-1' });
  assert.equal(describePdfError(coded, 'Failed.'), 'The signing draft changed after the edit. Reload it and try again.\nCHANGED');
  const server = Object.assign(new Error('The page\nis missing.'), { code: 'invalid-page', requestId: 'req-7' });
  assert.equal(describePdfError(server, 'Failed.'), 'The page is missing.\ninvalid-page\nreq-7');
  assert.equal(describePdfError(new Error('socket hang up'), 'Failed.'), 'Failed.');
});
