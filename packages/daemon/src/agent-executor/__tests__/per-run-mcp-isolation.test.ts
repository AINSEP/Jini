/** Security review C condition (2): a launch must match its plan. CMS host stress run 2, 2026-12-10. */
import { describe, expect, it, vi } from 'vitest';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { assertPerRunMcpIsolation, buildRunArgs } from '../launch-configuration.js';

const isolatedArgs = (args: readonly string[]) => args.includes('--isolate');
const claim = { perRun: 'fixture@1.0.0@2026-12-10', isolatedArgs };
const off = { nativeToolAccess: true, nativeCapabilities: { userMcp: false } };

describe('assertPerRunMcpIsolation', () => {
  it('refuses a launch with personal MCP off whose argv the claim does not accept', () => {
    expect(() => assertPerRunMcpIsolation({ def: { id: 'fixture', mcpIsolation: claim }, options: off, argv: ['run'] })).toThrow(/do not isolate MCP/);
    expect(() => assertPerRunMcpIsolation({ def: { id: 'fixture', mcpIsolation: claim }, options: { nativeToolAccess: false }, argv: ['run'] })).toThrow(/do not isolate MCP/);
  });

  it('allows an isolating argv, and does not apply when personal MCP is on or unset or there is no per-run claim', () => {
    expect(() => assertPerRunMcpIsolation({ def: { id: 'fixture', mcpIsolation: claim }, options: off, argv: ['run', '--isolate'] })).not.toThrow();
    expect(() => assertPerRunMcpIsolation({ def: { id: 'fixture', mcpIsolation: claim }, options: { nativeCapabilities: { userMcp: true } }, argv: ['run'] })).not.toThrow();
    expect(() => assertPerRunMcpIsolation({ def: { id: 'fixture', mcpIsolation: claim }, options: {}, argv: ['run'] })).not.toThrow();
    expect(() => assertPerRunMcpIsolation({ def: { id: 'fixture', mcpIsolation: 'no-client' }, options: off, argv: ['run'] })).not.toThrow();
    expect(() => assertPerRunMcpIsolation({ def: { id: 'fixture' }, options: off, argv: ['run'] })).not.toThrow();
  });

  it('buildRunArgs fails the run before spawn when the built argv breaks the claim', async () => {
    const def = { id: 'fixture', name: 'Fixture', bin: 'fixture', mcpIsolation: claim, buildArgs: () => ['run'] } as unknown as RuntimeAgentDef;
    const failBeforeSpawn = vi.fn(async () => { throw new Error('failed before spawn'); });
    const releaseStagedResources = vi.fn(async () => {});
    await expect(buildRunArgs({ input: { runId: 'r1', def, imageDelivery: { prompt: 'hi' } as never, imagePaths: undefined,
      runInput: { ...off } as never, systemPromptOverlay: undefined, overlayDelivery: { prompt: 'hi', extraArgs: [] } as never, runtimeContext: undefined },
    deps: { releaseStagedResources, failBeforeSpawn } })).rejects.toThrow('failed before spawn');
    expect(releaseStagedResources).toHaveBeenCalledOnce();
    expect(failBeforeSpawn).toHaveBeenCalledWith(expect.objectContaining({ runId: 'r1', code: 'AGENT_SPAWN_FAILED', message: expect.stringMatching(/do not isolate MCP/) }));
  });
});
