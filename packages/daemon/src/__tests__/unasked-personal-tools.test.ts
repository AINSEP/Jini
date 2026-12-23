import { describe, expect, it } from 'vitest';
import { unaskedPersonalToolsStatus } from '../agent-executor/unasked-personal-tools.js';

describe('unaskedPersonalToolsStatus', () => {
  it('says tools are refused when the launch added ask rules', () => {
    const status = unaskedPersonalToolsStatus({ agentName: 'OpenCode', servers: [{ serverName: 'mail', toolPrefix: 'mail_' }] });
    expect(status.label).toBe('personal_tool_approval_refused');
    expect(status.detail).toContain('refused in this mode');
    expect(status.detail).toContain('Tools your OpenCode permission rules already allow');
  });

  it('says tools run as usual when no ask rule was added', () => {
    for (const servers of [undefined, []]) {
      expect(unaskedPersonalToolsStatus({ agentName: 'OpenCode', servers }).label).toBe('personal_tool_approval_unsupported');
    }
  });
});
