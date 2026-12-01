import { describe, expect, it } from 'vitest';
import { readFlagValue } from '../process.js';

describe('@jini-ai/platform — process — readFlagValue', () => {
  it('reads both "--flag value" and inline "--flag=value" forms', () => {
    expect(readFlagValue({ args: ['--fake-app', 'ui'], flagName: '--fake-app' })).toBe('ui');
    expect(readFlagValue({ args: ['--fake-app=ui'], flagName: '--fake-app' })).toBe('ui');
  });

  it('returns null when the flag is absent', () => {
    expect(readFlagValue({ args: ['--other=1'], flagName: '--fake-app' })).toBeNull();
  });

  it('returns null when the flag is the last token with no following value', () => {
    expect(readFlagValue({ args: ['--fake-app'], flagName: '--fake-app' })).toBeNull();
  });
});
