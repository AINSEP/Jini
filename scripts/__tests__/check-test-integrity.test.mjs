import { expect, it } from 'vitest';
import { compareTestIntegrity, scanTestIntegrity } from '../check-test-integrity.mjs';

it('separates actual suppressions from code, fixture text, and ordinary test selection', () => {
  const file = 'packages/chat/src/react/example.test.tsx';
  const source = [
    'const text = "test.only() /* c8 ignore next */";',
    'const request = { skip() {} }; request.skip();',
    "import { test as contract, describe } from 'vitest';",
    'contract.only.each([1])("focused", () => {});',
    'describe.skip("disabled", () => {});',
    '/* v8 ignore next -- @preserve */',
    'const actual = 1;',
    'test("ordinary", () => {});',
    'test.skipIf(true)("always skipped", () => {});',
    'test.runIf(false)("never runs", () => {});',
    'test.skipIf(isHeadless)("assigned to the graphical job", () => {});',
  ].join('\n');
  const config = { file: 'packages/chat/vitest.config.ts', source: "export default { test: { exclude: ['unrelated'], coverage: { exclude: ['src/private/**'] } } };" };
  expect(scanTestIntegrity({ files: [{ file, source }, config] })).toEqual([
    { file, rule: 'focused-test', detail: 'only', line: 4 },
    { file, rule: 'skipped-test', detail: 'skip', line: 5 },
    { file, rule: 'coverage-ignore', detail: 'v8 ignore next', line: 6 },
    { file, rule: 'skipped-test', detail: 'skipIf(true)', line: 9 },
    { file, rule: 'skipped-test', detail: 'runIf(false)', line: 10 },
    { file: config.file, rule: 'coverage-exclude', detail: '"src/private/**"', line: 1 },
  ]);
});

it('rejects a swapped exclusion and a higher count, but ignores line moves and deleted debt', () => {
  const row = (detail, line) => ({ file: 'vitest.config.ts', rule: 'coverage-exclude', detail, line });
  expect(compareTestIntegrity({
    base: [row('old/**', 2), row('retained/**', 4)],
    current: [row('retained/**', 6), row('retained/**', 7), row('replacement/**', 11)],
  })).toEqual([row('retained/**', 7), row('replacement/**', 11)]);
});
