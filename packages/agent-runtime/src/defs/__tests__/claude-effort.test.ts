import { describe, expect, it } from 'vitest';
import { CLAUDE_DEFAULT_EFFORT, CLAUDE_REASONING_OPTIONS, claudeDefaultEffort } from '../claude/effort.js';
import { parseClaudeInitializeMetadata } from '../../model-discovery-adapters.js';
import { initializeStdout } from './discovery-fakes.js';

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

  it('gives each listed model its own default level, and an alias the level of the model it resolves to', () => {
    const stdout = initializeStdout({ models: [
      { value: 'opus', resolvedModel: 'claude-opus-4-7' },
      { value: 'claude-fable-5-2' },
      { value: 'claude-sonnet-4-6' },
      { value: 'haiku' },
    ] });
    const rows = parseClaudeInitializeMetadata({ stdout })!.models;
    expect(rows.map((row) => [row.id, row.defaultReasoning])).toEqual([
      ['opus', 'xhigh'],
      ['claude-opus-4-7', 'xhigh'],
      ['claude-fable-5-2', 'medium'],
      ['claude-sonnet-4-6', 'high'],
      ['haiku', undefined],
    ]);
  });
});
