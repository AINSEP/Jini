import { expect, it } from 'vitest';
import { buildForkSeed, planMessageFork } from '../fork-from-message.js';

it('seeds the fork with only the transcript through the chosen message', () => {
  const plan = planMessageFork({ messageId: 'selected', messages: [
    { id: 'ask', role: 'user', content: 'Review the schedule' },
    { id: 'selected', role: 'assistant', content: 'Friday works <artifact>' },
    { id: 'later', role: 'user', content: 'Private later draft' },
  ] });
  expect(plan.title).toBe('Continue: Review the schedule');
  expect(buildForkSeed({ summary: plan.summary, conversationId: 'new' })).toMatchObject({
    id: 'fork-new', role: 'assistant',
    content: 'Earlier conversation excerpts for context only.\n\n```\nYou: Review the schedule\nAssistant: Friday works ‹artifact>\n```',
  });
});
