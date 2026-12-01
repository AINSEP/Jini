/**
 * @file R14: the reviewed caller list for `tracker: 'skip'`. The check is run on
 * files given in memory (known-bad and known-good), then on the real tree.
 */
import { expect, test } from 'vitest';
import { checkErrorDisclosureCallers, findDisclosureCallerViolations } from '../check-error-disclosure-callers.js';

const skipping = { file: 'packages/chat/src/visitor/reply.ts', text: 'export const told = (reporter, error) => reporter.record({ error, step: "Answer a visitor" }, { level: "warning", tracker: \'skip\' });\n' };

test('a production file that skips the tracker must be on its reviewed list', () => {
  expect(findDisclosureCallerViolations({ files: [skipping] })).toEqual([
    { rule: 'R14-error-disclosure-callers', file: skipping.file, reason: "uses tracker: 'skip' and is not on the reviewed caller list (skipping the tracker is only for a failure the caller caused and was told about). Add it to scripts/check-error-disclosure-callers.ts with the owner's reason, or remove the call." },
  ]);
  expect(findDisclosureCallerViolations({ files: [skipping] }, {
    trackerSkipCallers: [{ file: skipping.file, reason: 'a rate-limit refusal the visitor was told about' }],
  })).toEqual([]);
});

test('a listed file that no longer makes the call is reported, so the lists stay true', () => {
  expect(findDisclosureCallerViolations({ files: [{ file: skipping.file, text: 'export const nothing = 1;\n' }] }, { trackerSkipCallers: [{ file: skipping.file, reason: 'old' }] })).toEqual([
    { rule: 'R14-error-disclosure-callers', file: skipping.file, reason: "is on the reviewed caller list for tracker: 'skip' and no longer uses it. Remove the entry from scripts/check-error-disclosure-callers.ts." },
  ]);
});

test('tests, the defining modules, comments and other readers of the same words are not callers', () => {
  expect(findDisclosureCallerViolations({ files: [
    { file: 'packages/cms/src/export/__tests__/failure.test.ts', text: skipping.text },
    { file: 'packages/core/src/errors/testing.ts', text: skipping.text },
    { file: 'packages/core/src/errors/reporter.ts', text: "if (optional.tracker === 'skip') return;\nreadonly tracker?: 'report' | 'skip';\n" },
    { file: 'packages/cms/src/export/notes.ts', text: '// reporter.record(error, { tracker: "skip" }) is called by a reviewed owner\n/* { tracker: "skip" } */\nexport const trackerSkipCheck = 1;\nexport const mode = { tracker: "report" };\n' },
  ] })).toEqual([]);
});

// Reads and comment-strips every source file in the repository: 12s under a parallel workspace
// run, past Vitest's 5s default.
test('the real tree has no caller outside the reviewed lists', () => {
  expect(checkErrorDisclosureCallers()).toEqual([]);
}, 120_000);
