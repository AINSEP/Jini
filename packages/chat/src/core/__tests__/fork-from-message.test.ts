import { expect, it } from 'vitest';
import { acceptedInputUserEvent, projectAcceptedInputMessages } from '../accepted-input.js';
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

/** A row whose text loads on access; `reads` lists the ids whose text was asked for. */
function lazyRow(id: string, role: 'user' | 'assistant', reads: string[]) {
  return { id, role, get content() { reads.push(id); return `words ${id}`; } };
}

it('reads no later message, and no message text outside the carried rows, in a bounded scan', () => {
  const reads: string[] = [];
  const unread = () => { throw new Error('a later message was read'); };
  const messages = [
    lazyRow('1', 'user', reads), lazyRow('2', 'assistant', reads), lazyRow('3', 'user', reads),
    lazyRow('4', 'assistant', reads), lazyRow('5', 'user', reads), lazyRow('6', 'assistant', reads),
  ];
  Object.defineProperty(messages, 6, { get: unread, enumerable: true });
  const options = { limits: { maxMessages: 2 } };
  const plan = planMessageFork({ messages, messageId: '6' }, { ...options, boundedScan: true });
  expect([...new Set(reads)].sort()).toEqual(['1', '5', '6']);
  expect(plan.summary).toBe('Started with: words 1\nYou: words 5\nAssistant: words 6');
});

it('plans the same fork with and without the bounded scan, including queued inputs', () => {
  const input = (id: string, text: string) => ({ id, text });
  const messages = [
    { id: 'ask', role: 'user' as const, content: 'Plan' },
    { id: 'reply', role: 'assistant' as const, content: 'Draft', events: [
      acceptedInputUserEvent({ input: input('steer', 'Shorter') }, { receipt: 'accepted' }),
    ] },
    { id: 'batch', role: 'user' as const, content: 'Shorter\nBolder', events: [
      acceptedInputUserEvent({ input: input('batch', 'Shorter'), inputs: [input('steer', 'Shorter'), input('next', 'Bolder')] }, { receipt: 'accepted' }),
    ] },
    { id: 'done', role: 'assistant' as const, content: 'Done' },
  ];
  for (const messageId of ['ask', 'reply', 'next', 'done']) {
    expect(planMessageFork({ messages, messageId }, { boundedScan: true })).toEqual(planMessageFork({ messages, messageId }));
  }
  expect(() => planMessageFork({ messages, messageId: 'gone' }, { boundedScan: true })).toThrow('no longer available');
});

it.each([false, true])('skips the holes of a sparse transcript (boundedScan: %s)', boundedScan => {
  const messages: { id: string; role: 'user' | 'assistant'; content: string }[] = [];
  messages[1] = { id: 'ask', role: 'user', content: 'Plan' };
  messages[4] = { id: 'selected', role: 'assistant', content: 'Draft' };
  messages[6] = { id: 'later', role: 'user', content: 'Later' };
  expect(projectAcceptedInputMessages({ messages }).map(message => message.id)).toEqual(['ask', 'selected', 'later']);
  expect(planMessageFork({ messages, messageId: 'selected' }, { boundedScan }).summary).toBe('You: Plan\nAssistant: Draft');
});
