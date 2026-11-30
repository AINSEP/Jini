import { describe, expect, it } from 'vitest';
import { compareTestAssertions, selectAssertionReviewSample } from '../lib/test-assertion-review.js';

describe('assertion review candidates', () => {
  it('surfaces an exact assertion replaced by a weak assertion despite additive tests', () => {
    const review = compareTestAssertions({ file: 'parser.test.ts',
      before: "it('keeps the payload', () => { expect(result).toEqual({ text: 'kept' }); });",
      after: `it('keeps the payload', () => { expect(result).toBeDefined(); });
        it('adds coverage', () => { expect(other).toBe(42); });`,
    });
    expect(review.before).toEqual({ registrations: 1, assertions: 1 });
    expect(review.after).toEqual({ registrations: 2, assertions: 2 });
    expect(review.removedAssertions).toEqual([{
      scope: ['keeps the payload'], expression: 'expect(result).toEqual({ text: \'kept\' })', line: 1,
    }]);
    expect(review.removedTests).toEqual([]);
  });

  it('does not let an identical assertion in a new test hide removal from an old test', () => {
    const review = compareTestAssertions({ file: 'parser.test.ts',
      before: "it('original', () => { expect(result).toBe(42); });",
      after: "it('original', () => {}); it('added', () => { expect(result).toBe(42); });",
    });
    expect(review.removedAssertions.map(item => item.scope)).toEqual([['original']]);
  });

  it('compares a multiset so a duplicated assertion cannot conceal a deletion', () => {
    const review = compareTestAssertions({ file: 'parser.test.ts',
      before: "it('same', () => { expect(result).toBe(42); expect(result).toBe(42); });",
      after: "it('same', () => { expect(result).toBe(42); });",
    });
    expect(review.removedAssertions.map(item => item.expression)).toEqual(['expect(result).toBe(42)']);
    expect(review.before.assertions).toBe(2);
    expect(review.after.assertions).toBe(1);
  });

  it('ignores formatting and comments but preserves whitespace inside expected strings', () => {
    const before = "it('text', () => { expect(result).toBe('a b'); });";
    const formatted = "it('text', () => { expect( result ) /* explanation */ .toBe( 'a b' ); });";
    expect(compareTestAssertions({ file: 'text.test.ts', before, after: formatted }).removedAssertions).toEqual([]);
    expect(compareTestAssertions({ file: 'text.test.ts', before,
      after: formatted.replace("'a b'", "'ab'"),
    }).removedAssertions.map(item => item.expression)).toEqual(["expect(result).toBe('a b')"]);
  });

  it('keeps suite scopes, parameterized registrations and asynchronous matcher chains', () => {
    const before = `describe('outer', () => {
      it.each([1, 2])('value %s', async () => { await expect(result).resolves.not.toEqual(0); });
    }); describe('other', () => { it('value %s', () => { expect(result).toBe(1); }); });`;
    const review = compareTestAssertions({ file: 'async.test.ts', before,
      after: before.replace('resolves.not.toEqual(0)', 'resolves.toBeDefined()'),
    });
    expect(review.before).toEqual({ registrations: 2, assertions: 2 });
    expect(review.removedAssertions.map(item => ({ scope: item.scope, line: item.line }))).toEqual([
      { scope: ['outer', 'value %s'], line: 2 },
    ]);
  });

  it('does not count asymmetric matchers or assertion plans as extra assertions', () => {
    const source = `it('shape', () => {
      expect.assertions(1); expect(result).toEqual(expect.objectContaining({ id: expect.any(String) }));
    });`;
    const review = compareTestAssertions({ file: 'shape.test.ts', before: source, after: source });
    expect(review.before).toEqual({ registrations: 1, assertions: 1 });
    expect(review.removedAssertions).toEqual([]);
  });

  it('reports deleted files, tests and helper assertions rather than dropping them from the sample', () => {
    const review = compareTestAssertions({ file: 'deleted.test.ts', after: '',
      before: "function check() { expect(result).toBe(1); } it('original', check);",
    });
    expect(review.after).toEqual({ registrations: 0, assertions: 0 });
    expect(review.removedTests.map(item => item.scope)).toEqual([['original']]);
    expect(review.removedAssertions.map(item => item.scope)).toEqual([[]]);
  });

  it('flags newly restricted tests and suites even when assertion text survives', () => {
    const before = "describe('suite', () => { it('original', () => { expect(result).toBe(1); }); });";
    const after = before.replace("describe('suite'", "describe.skip('suite'");
    const review = compareTestAssertions({ file: 'restricted.test.ts', before, after });
    expect(review.removedAssertions).toEqual([]);
    expect(review.newRestrictions).toEqual([{ scope: ['suite'], mode: 'skip', line: 1 }]);
    expect(compareTestAssertions({ file: 'restricted.test.ts', before: after, after }).newRestrictions).toEqual([]);
  });
});

describe('bounded final review sample', () => {
  const additive = (file: string) => compareTestAssertions({ file, before: '',
    after: "it('added', () => { expect(result).toBe(42); });",
  });

  it('selects ten percent deterministically, independently of input order', () => {
    const files = Array.from({ length: 21 }, (_, index) => additive(`file-${index}.test.ts`));
    const sample = selectAssertionReviewSample({ files });
    expect(sample.sampled).toHaveLength(3);
    expect(sample.required).toEqual([]);
    expect(selectAssertionReviewSample({ files: [...files].reverse() })).toEqual(sample);
    expect(new Set(sample.sampled).size).toBe(3);
    expect(sample.sampled.every(file => files.some(item => item.file === file))).toBe(true);
  });

  it('always includes removals and restrictions in addition to the ten percent sample', () => {
    const removed = compareTestAssertions({ file: 'removed.test.ts',
      before: "it('gone', () => { expect(result).toBe(1); });", after: '',
    });
    const restricted = compareTestAssertions({ file: 'restricted.test.ts',
      before: "it('test', () => { expect(result).toBe(1); });",
      after: "it.skip('test', () => { expect(result).toBe(1); });",
    });
    const files = [removed, restricted, ...Array.from({ length: 20 }, (_, index) => additive(`${index}.test.ts`))];
    const sample = selectAssertionReviewSample({ files });
    expect(sample.required).toEqual(['removed.test.ts', 'restricted.test.ts']);
    expect(sample.sampled).toHaveLength(2);
    expect(sample.sampled).not.toContain('removed.test.ts');
    expect(sample.sampled).not.toContain('restricted.test.ts');
  });

  it('handles an empty diff without inventing a review target', () => {
    expect(selectAssertionReviewSample({ files: [] })).toEqual({ required: [], sampled: [] });
  });
});
