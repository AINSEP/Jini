import { expect, test } from 'vitest';
import { needsActionApproval } from '../index.js';

test.each([
  ['browser_click', 'Delete account', true],
  ['click', 'Top up', true],
  ['computer_click', 'Go live', true],
  ['browser_click', 'Send message', true],
  ['send_email', '', true],
  ['browser_click', 'Preview', false],
  ['click', 'Newspaper', false],
])('%s on %s', (toolName, targetName, expected) => {
  expect(needsActionApproval({ toolName, targetName })).toBe(expected);
});
