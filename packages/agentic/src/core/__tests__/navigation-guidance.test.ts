import { expect, it } from 'vitest';
import { appendNavigationTurnGuidance, NAVIGATION_TURN_GUIDANCE } from '../index.js';

it('appends guidance to show one visible result at the end and respect stay here and chat-only replies', () => {
  expect(NAVIGATION_TURN_GUIDANCE).toContain('stay here');
  expect(NAVIGATION_TURN_GUIDANCE).toContain('chat only');
  expect(NAVIGATION_TURN_GUIDANCE).toContain('once');
  expect(NAVIGATION_TURN_GUIDANCE).toContain('last step');
  expect(appendNavigationTurnGuidance({ prompt: 'Host instructions' })).toBe(`Host instructions\n\n${NAVIGATION_TURN_GUIDANCE}`);
  expect(appendNavigationTurnGuidance({ prompt: '' })).toBe(NAVIGATION_TURN_GUIDANCE);
});
