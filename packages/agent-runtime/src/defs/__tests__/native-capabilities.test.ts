import { describe, expect, it } from 'vitest';
import { claudeAgentDef } from '../claude/index.js';
import { codexAgentDef } from '../codex/index.js';

describe('per-run native capability overrides', () => {
  it('retains an explicit shell/file deny even when the other capabilities are granted', () => {
    const args = claudeAgentDef.buildArgs({ prompt: '', imagePaths: [] }, { options: {
      nativeToolAccess: true, cliParity: true, permissionMode: 'bypass',
      nativeCapabilities: { shell: false, fileWrite: false }, disallowedTools: ['Read(/secret)'],
    } });
    for (const tool of ['Bash', 'Edit', 'Write', 'Read(/secret)']) expect(args).toContain(tool);
  });
  it('isolates personal MCP independently of shell access and staged host tools', () => {
    const args = claudeAgentDef.buildArgs({ prompt: '', imagePaths: [] }, { options: {
      nativeToolAccess: true, cliParity: true, permissionMode: 'bypass', nativeCapabilities: { userMcp: false },
    }, runtimeContext: { mcpJsonPath: '/run/mcp.json' } });
    expect(args).toContain('--strict-mcp-config');
    expect(args).toContain('/run/mcp.json');
  });
  it('disables subagents, web and workflows independently', () => {
    const args = claudeAgentDef.buildArgs({ prompt: '', imagePaths: [] }, { options: {
      nativeToolAccess: true, nativeCapabilities: { subagents: false, web: false, workflows: false },
    } });
    for (const tool of ['Task', 'Agent', 'WebFetch', 'WebSearch', 'CronCreate', 'Workflow']) expect(args).toContain(tool);
    expect(args).not.toContain('Bash');
  });
  it.each([undefined, 'thread'])('enforces Codex restrictions on create and resume (%s)', resumeSessionId => {
    const args = codexAgentDef.buildArgs({ prompt: '', imagePaths: [] }, { options: {
      nativeToolAccess: true, cliParity: true, permissionMode: 'bypass',
      nativeCapabilities: { shell: false, fileWrite: false, subagents: false, web: false },
    }, runtimeContext: resumeSessionId === undefined ? {} : { resumeSessionId } });
    for (const override of ['features.shell_tool=false', 'features.unified_exec=false', 'sandbox_mode="read-only"',
      'features.multi_agent=false', 'web_search="disabled"']) expect(args).toContain(override);
  });
});

it.each([undefined, 'thread'])('preserves the multi-agent denial on current CLI launches (%s)', resumeSessionId => {
  const runtimeContext = resumeSessionId === undefined ? {} : { resumeSessionId };
  const cliVersion = 'codex-cli 0.172.0-alpha.2';
  for (const policy of [{ nativeToolAccess: false }, { nativeCapabilities: { subagents: false } }]) {
    const args = codexAgentDef.buildArgs({ prompt: '', imagePaths: [] }, { options: { ...policy, cliVersion }, runtimeContext });
    expect(args).toContain('features.multi_agent_v2=false');
  }
  const old = codexAgentDef.buildArgs({ prompt: '', imagePaths: [] },
    { options: { cliVersion: 'codex-cli 0.110.0', nativeToolAccess: false }, runtimeContext });
  expect(old).not.toContain('features.multi_agent_v2=false');
});
