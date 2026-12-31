import { expect, it } from 'vitest';
import { classifyControlAction } from '../control-action.js';

it.each([
  ['delete_item', 'Draft', 'deletion'],
  ['click', 'Pay now', 'spending'],
  ['click', 'Send message', 'outbound'],
  ['click', 'Open details', null],
])('classifies %s on %s by tool and target', (toolName, label, reason) => {
  expect(classifyControlAction({ surface: 'app', toolName, name: label }).reason).toBe(reason);
  expect(classifyControlAction({ surface: 'browser', toolName, text: label }).reason).toBe(reason);
});
