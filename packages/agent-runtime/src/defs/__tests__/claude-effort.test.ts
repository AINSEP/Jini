import { savedChoices } from './previous-models.js';
import { describe, expect, it } from 'vitest';
import { CLAUDE_DEFAULT_EFFORT, CLAUDE_REASONING_OPTIONS, claudeDefaultEffort } from '../claude/effort.js';
import { claudeAgentDef } from '../claude/index.js';

// Levels per code.claude.com/docs/en/model-config (read 2026-12-14): Fable 5.2 and the 5.5
// generation default to medium, Opus 4.7 to xhigh, every other model in the effort table to high.
describe('claudeDefaultEffort', () => {
  it.each([
    ['claude-opus-4-7', 'xhigh'],
    ['claude-opus-4.7', 'xhigh'],
    ['claude-fable-5-2', 'medium'],
    ['claude-opus-5-6', 'medium'],
    ['claude-sonnet-5-6', 'medium'],
    ['claude-opus-5-5', 'medium'],
    ['claude-sonnet-5-5', 'medium'],
    ['claude-haiku-5-5', 'medium'],
    ['CLAUDE-OPUS-5.5', 'medium'],
    ['claude-opus-4-8', 'high'],
    ['claude-opus-4-70', 'high'],
    ['claude-sonnet-4-6', 'high'],
    ['claude-fable-5-1', 'high'],
    ['claude-haiku-4-5-20251001', 'high'],
  ])('gives %s the level %s', (modelId, expected) => {
    expect(claudeDefaultEffort({ modelId })).toBe(expected);
  });

  it.each(['', 'default', 'opus', 'sonnet', 'fable', 'haiku', 'gpt-6.3-astra', 'my-routed-model'])(
    'leaves the alias or non-Claude id %j to the agent-wide default',
    (modelId) => {
      expect(claudeDefaultEffort({ modelId })).toBeUndefined();
    },
  );
});

describe('Claude effort options', () => {
  it('offers low through xhigh only, with medium as the agent-wide default', () => {
    expect(CLAUDE_REASONING_OPTIONS.map((option) => option.id)).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(CLAUDE_DEFAULT_EFFORT).toBe('medium');
  });

  it('annotates every concrete fallback model with its own default level, and no alias row', () => {
    const byId = new Map(savedChoices(claudeAgentDef).map((model) => [model.id, model.defaultReasoning]));
    expect(byId.get('claude-opus-4-7')).toBe('xhigh');
    expect(byId.get('claude-opus-5-5')).toBe('medium');
    expect(byId.get('claude-fable-5-2')).toBe('medium');
    expect(byId.get('claude-sonnet-4-6')).toBe('high');
    for (const alias of ['default', 'fable', 'sonnet', 'opus', 'haiku']) expect(byId.get(alias)).toBeUndefined();
    for (const model of savedChoices(claudeAgentDef)) {
      if (model.id.startsWith('claude-')) expect(model.defaultReasoning).toMatch(/^(medium|high|xhigh)$/);
    }
  });
});
