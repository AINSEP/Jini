import { describe, expect, it } from 'vitest';
import { shortAgentVersion } from '../agent-version.js';

describe('shortAgentVersion', () => {
  // Regression: the picker showed Hermes's whole first line, which overlapped the agent name.
  it('reduces the Hermes version line to its dated release', () => {
    expect(shortAgentVersion({ raw: 'Hermes Agent vgit.64a0dbb (2026.9.24) · stable · local 64a0dbbceddb' })).toBe('2026.9.24');
  });

  it.each([
    ['1.2.3', '1.2.3'],
    ['claude 2.1.0 (Claude Code)', '2.1.0'],
    ['aider 0.86.1', '0.86.1'],
    ['codex-cli 0.145.0', '0.145.0'],
    ['v0.4.0-beta.2', '0.4.0-beta.2'],
    ['opencode 1.0.0\nextra build notes', '1.0.0'],
    ['  2026.9.24  ', '2026.9.24'],
  ])('takes the release token from %j', (raw, expected) => {
    expect(shortAgentVersion({ raw })).toBe(expected);
  });

  it('falls back to a git build tag when the line has no dotted release', () => {
    expect(shortAgentVersion({ raw: 'Hermes Agent vgit.64a0dbb · stable' })).toBe('vgit.64a0dbb');
  });

  it('keeps a line with no recognisable token as it is, trimmed to its first line', () => {
    expect(shortAgentVersion({ raw: ' nightly build \nsecond line' })).toBe('nightly build');
  });

  it('is idempotent on its own output', () => {
    for (const raw of ['Hermes Agent vgit.64a0dbb (2026.9.24) · stable', 'Hermes vgit.64a0dbb', 'aider 0.86.1']) {
      const once = shortAgentVersion({ raw });
      expect(shortAgentVersion({ raw: once })).toBe(once);
    }
  });
});
