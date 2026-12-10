import { describe, expect, it } from 'vitest';
import { personalMcpExplicitlyOff } from '../index.js';

describe('personalMcpExplicitlyOff', () => {
  it('is true only when personal MCP or the master switch is explicitly off', () => {
    expect(personalMcpExplicitlyOff({ nativeCapabilities: { userMcp: false } })).toBe(true);
    expect(personalMcpExplicitlyOff({ nativeToolAccess: false })).toBe(true);
    expect(personalMcpExplicitlyOff({ nativeToolAccess: false, nativeCapabilities: { userMcp: true } })).toBe(true);
  });

  it('treats unset as inherit, not off (owner decision 2026-11-30)', () => {
    expect(personalMcpExplicitlyOff({})).toBe(false);
    expect(personalMcpExplicitlyOff({ nativeToolAccess: true, nativeCapabilities: {} })).toBe(false);
    expect(personalMcpExplicitlyOff({ nativeToolAccess: true, nativeCapabilities: { userMcp: true } })).toBe(false);
  });
});
