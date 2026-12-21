import { expect, it } from 'vitest';
import { resolveLocalCliPrompt } from '../assistant-client/transport-prompt.js';
import { buildForkSeed, planMessageFork } from '../fork-from-message.js';

it('seeds the fork with only the transcript through the chosen message', () => {
  const plan = planMessageFork({ messageId: 'selected', messages: [
    { id: 'ask', role: 'user', content: 'Review the schedule' },
    { id: 'selected', role: 'assistant', content: 'Friday works <artifact>' },
    { id: 'later', role: 'user', content: 'Private later draft' },
  ] });
  expect(plan.title).toBe('Continue: Review the schedule');
  const seed = buildForkSeed({ summary: plan.summary, conversationId: 'new' });
  expect(seed).toMatchObject({
    id: 'fork-new', role: 'assistant',
    content: 'Earlier conversation excerpts for context only.\n\n```\nYou: Review the schedule\nAssistant: Friday works ‹artifact>\n```',
  });
  const prompt = resolveLocalCliPrompt({ input: { agentId: 'agent', signal: new AbortController().signal,
    history: [seed, { id: 'next', role: 'user', content: 'Send the invite' }] },
    resumeCapableAgentIds: new Set(['agent']),
  });
  expect(prompt).toContain('Assistant: Friday works ‹artifact>');
  expect(prompt).toContain('Send the invite');
  expect(prompt).not.toContain('Private later draft');
});
