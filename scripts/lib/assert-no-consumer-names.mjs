import assert from 'node:assert/strict';
import { findNameLines, hashName, NAME_HASHES, NAME_LENGTHS } from '../check-consumer-names.mjs';

// Also matches inside a longer word (`xName`, `NameWord`), which the repository-wide check does not.
function holdsNameInside(text) {
  const lower = text.toLowerCase();
  return [...NAME_LENGTHS].some(length => Array.from({ length: Math.max(0, lower.length - length + 1) },
    (_, at) => lower.slice(at, at + length)).some(window => NAME_HASHES.has(hashName(window))));
}

/** Fails when `text` names a consumer app. For tests asserting that shipped text stays host-neutral. */
export function assertNoConsumerNames(text, label = 'text') {
  assert.equal(typeof text, 'string', `${label}: expected text`);
  assert.ok(!holdsNameInside(text) && findNameLines(text).length === 0, `${label}: names a consumer app`);
}
