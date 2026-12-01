import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { isValidElementHandle, resolveHandleSelector } from '@jini-ai/core/agent-handles';

/**
 * The canonical Core grammar protects selectors and is shared with HTML region tooling.
 * Read its source so changing the pattern or bound still requires revisiting this conformance
 * test deliberately. The explicit accepted/rejected cases also pin the policy independently.
 */
const GRAMMAR_SOURCE_PATH = fileURLToPath(
  new URL('../../../../core/src/agent-handles/element-handles.ts', import.meta.url),
);

function extractCanonicalGrammar(): { test: (handle: string) => boolean } {
  const source = readFileSync(GRAMMAR_SOURCE_PATH, 'utf8');

  const patternMatch = /^const HANDLE_PATTERN = \/(.+)\/;$/m.exec(source);
  const lengthMatch = /^const MAX_HANDLE_LENGTH = (\d+);$/m.exec(source);

  // Not `expect` calls: a failure here means the extraction is stale, not that the grammars
  // disagree, and the two deserve different messages.
  if (!patternMatch || !lengthMatch) {
    throw new Error(
      `could not extract the handle grammar from ${GRAMMAR_SOURCE_PATH}. It was restructured or `
      + 'renamed. Re-read it, confirm the grammar still matches this package\'s, and update the '
      + 'extraction below — do not delete this test.',
    );
  }

  const pattern = new RegExp(patternMatch[1] as string);
  const maxLength = Number(lengthMatch[1]);
  return {
    test: (handle: string) => handle.length > 0 && handle.length <= maxLength && pattern.test(handle),
  };
}

describe('data-agent-element handles follow the canonical Core grammar', () => {
  const region = extractCanonicalGrammar();

  const CASES: readonly string[] = [
    // Accepted today.
    'hero', 'a', 'x1', 'main-content', 'a-b-c', 'x-1', '0', 'x'.repeat(128),
    // Rejected on shape.
    '', 'Hero', 'HERO', 'a--b', '-a', 'a-', '-', 'a_b', 'a.b', 'a b',
    // Rejected on length.
    'x'.repeat(129), 'x'.repeat(1000),
    // The cases the grammar exists for: anything that could break out of
    // `[data-agent-element="<handle>"]` or reach a wider selector.
    'a"]', 'a"] , [data-agent-element="b', "a']", 'a\\b', 'a\tb', 'a\nb',
    'a[b', 'a]b', 'a*b', 'a>b', 'a,b', 'a:hover', '*', '[data-agent-element]',
  ];

  it.each(CASES)('agrees on %j', (handle) => {
    expect(region.test(handle)).toBe(isValidElementHandle({ handle }));
    if (isValidElementHandle({ handle })) {
      expect(resolveHandleSelector({ handle })).toBe(`[data-agent-element="${handle}"]`);
    } else {
      expect(() => resolveHandleSelector({ handle })).toThrow(/invalid element handle/);
    }
  });

  it('keeps the region handle acceptance and refusal policy', () => {
    expect(isValidElementHandle({ handle: 'hero' })).toBe(true);
    expect(isValidElementHandle({ handle: 'hero-section-2' })).toBe(true);
    expect(isValidElementHandle({ handle: 'Hero' })).toBe(false);
    expect(isValidElementHandle({ handle: 'hero--x' })).toBe(false);
    expect(isValidElementHandle({ handle: 'a"]' })).toBe(false);
    expect(isValidElementHandle({ handle: '' })).toBe(false);
    expect(isValidElementHandle({ handle: 'a'.repeat(129) })).toBe(false);
  });

  it('covers both verdicts, so a grammar that accepted or rejected everything would not pass silently', () => {
    const verdicts = CASES.map((h) => isValidElementHandle({ handle: h }));
    expect(verdicts).toContain(true);
    expect(verdicts).toContain(false);
  });
});
