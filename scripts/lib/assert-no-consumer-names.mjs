import assert from 'node:assert/strict';
import { findNameLines, hashName, NAME_HASHES, NAME_LENGTHS } from '../check-consumer-names.mjs';

// Also matches inside a longer word (`xName`, `NameWord`), which the repository-wide check does not.
function holdsNameInside(text) {
  const lower = text.toLowerCase();
  for (const length of NAME_LENGTHS) {
    const seen = new Set();
    for (let at = 0; at + length <= lower.length; at++) {
      const window = lower.slice(at, at + length);
      if (seen.has(window)) continue;
      if (NAME_HASHES.has(hashName(window))) return true;
      seen.add(window);
    }
  }
  return false;
}

/** Fails when `text` names a consumer app. For tests asserting that shipped text stays host-neutral. */
export function assertNoConsumerNames(text, label = 'text') {
  assert.equal(typeof text, 'string', `${label}: expected text`);
  assert.ok(!holdsNameInside(text) && findNameLines(text).length === 0, `${label}: names a consumer app`);
}
