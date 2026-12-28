import { describe, expect, it } from 'vitest';

import { buildForkSeed, isForkSeed, planMessageFork } from '../fork-from-message.js';
import { MAX_CONVERSATION_TITLE_LENGTH } from '../conversation-title.js';
import type { ChatMessage } from '../messages.js';

const say = (id: string, role: ChatMessage['role'], content: string): ChatMessage => ({ id, role, content });
const messages = [say('1', 'user', 'Plan the launch'), say('2', 'assistant', 'Draft'), say('3', 'user', 'Shorter'), say('4', 'assistant', 'x'.repeat(100))];

describe('planMessageFork limits', () => {
  it('carries the whole transcript without limits', () => {
    const plan = planMessageFork({ messages, messageId: '4' });
    expect(plan.summary).toBe(`You: Plan the launch\nAssistant: Draft\nYou: Shorter\nAssistant: ${'x'.repeat(100)}`);
    expect(plan.title).toBe('Continue: Plan the launch');
  });

  it('keeps a bounded tail and the opening request', () => {
    const plan = planMessageFork({ messages, messageId: '4' }, { limits: { maxMessages: 2, maxSummaryChars: 80 } });
    expect(plan.summary.split('\n')).toEqual(['Started with: Plan the launch', 'You: Shorter', expect.stringMatching(/^Assistant: x+…$/)]);
    expect(plan.summary.length).toBeLessThanOrEqual(80);
    expect(plan.excerpts.map(({ role }) => role)).toEqual(['user', 'assistant']);
    expect(plan.title).toBe('Continue: Plan the launch');
  });

  it('cuts each message and the opening, and marks a cut title', () => {
    const long = [say('1', 'user', 'a'.repeat(500)), say('2', 'assistant', 'done')];
    expect(planMessageFork({ messages: long, messageId: '2' }, { limits: { maxMessageChars: 10 } }).excerpts[0]?.text).toBe(`${'a'.repeat(9)}…`);
    expect(planMessageFork({ messages: long, messageId: '2' }, { limits: { maxMessages: 1, maxIntentChars: 5 } }).summary)
      .toBe('Started with: aaaa…\nAssistant: done');
    const { title } = planMessageFork({ messages: long, messageId: '2' }, { limits: {} });
    expect(title).toHaveLength(MAX_CONVERSATION_TITLE_LENGTH);
    expect(title.endsWith('…')).toBe(true);
  });
});

describe('buildForkSeed source link', () => {
  it('leads with the host link and is still a fork seed', () => {
    const linked = buildForkSeed({ summary: 'You: hi', conversationId: 'c' }, { sourceHref: '/chats/a' });
    expect(linked.content.startsWith('[Open earlier chat](/chats/a)\n\nEarlier conversation excerpts')).toBe(true);
    expect(isForkSeed(linked)).toBe(true);
    const plain = buildForkSeed({ summary: 'You: hi', conversationId: 'c' });
    expect(plain.content.startsWith('Earlier conversation excerpts')).toBe(true);
    expect(isForkSeed(plain)).toBe(true);
  });
});
