import { describe, expect, it } from 'vitest';
import { claudeAgentDef } from '../claude/index.js';
import { codexAgentDef } from '../codex/index.js';
import { opencodeAgentDef } from '../opencode/index.js';

const sessionId = '11111111-2222-4333-8444-555555555555';

// Lines captured from each installed CLI asked to resume a session that does not exist.
describe('isLostSessionError', () => {
  it.each([
    ['claude', claudeAgentDef, `No conversation found with session ID: ${sessionId}`],
    ['codex', codexAgentDef, `Error: thread/resume: thread/resume failed: no rollout found for thread id ${sessionId} (code -32600)`],
    ['opencode', opencodeAgentDef, 'Error: Session not found'],
  ])('%s recognizes its own lost-session line', (_name, def, line) => {
    expect(def.isLostSessionError({ line, sessionId })).toBe(true);
  });

  it.each([
    ['claude, another session', claudeAgentDef, 'No conversation found with session ID: other'],
    ['codex, a helper thread', codexAgentDef, 'no rollout found for thread id other'],
    ['opencode, words inside a sentence', opencodeAgentDef, 'The log says Session not found when the id is wrong.'],
  ])('rejects %s', (_name, def, line) => {
    expect(def.isLostSessionError({ line, sessionId })).toBe(false);
  });
});
