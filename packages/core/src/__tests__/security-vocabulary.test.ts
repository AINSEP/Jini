import { describe, expect, it } from 'vitest';
import * as core from '../index.js';
import { AGENT_FAILURE_SECRET_SHAPE_RE } from '../secret-shapes.js';

describe('baseline security vocabulary', () => {
  it('pins the original agent-failure expression, alternative order and global flag', () => {
    // `\w` was spelled `[\w]` before the shapes were split into named parts; same set either way.
    const original = /\b(?:AIza[\w-]+|AQ\.[\w.\/-]+|sk-[\w.-]+|gh[pousr]_\w+|github_pat_\w+|ya29\.[\w.-]+|eyJ[\w-]+\.[\w-]+(?:\.[\w-]+)?)/g;
    expect(AGENT_FAILURE_SECRET_SHAPE_RE.source).toBe(original.source);
    expect(AGENT_FAILURE_SECRET_SHAPE_RE.flags).toBe('g');
  });

  it.each([
    'AIzaA-_9', 'AQ.a/b.c-d', 'sk-a.b-c_d', 'ghp_a', 'gho_a', 'ghu_a', 'ghs_a', 'ghr_a',
    'github_pat_a', 'ya29.a.b-c_d', 'eyJabc.def', 'eyJabc.def.ghi',
  ])('matches existing short token shapes: %s', token => {
    expect(`failure: ${token}!`.replace(AGENT_FAILURE_SECRET_SHAPE_RE, '[REDACTED]')).toBe('failure: [REDACTED]!');
  });

  it.each(['AIza', 'AQ.', 'sk-', 'ghp_', 'ghx_a', 'github_pat_', 'ya29.', 'eyJabc', 'xsk-secret'])('preserves near misses: %s', text => {
    expect(text.replace(AGENT_FAILURE_SECRET_SHAPE_RE, '[REDACTED]')).toBe(text);
  });

  it('replaces multiple tokens and remains stable across repeat calls', () => {
    for (let call = 0; call < 3; call++) {
      expect('sk-short ghp_short github_pat_short'.replace(AGENT_FAILURE_SECRET_SHAPE_RE, '[REDACTED]'))
        .toBe('[REDACTED] [REDACTED] [REDACTED]');
    }
  });

  it('exports the same vocabulary through the public root', () => {
    expect(core.AGENT_FAILURE_SECRET_SHAPE_RE).toBe(AGENT_FAILURE_SECRET_SHAPE_RE);
  });
});
