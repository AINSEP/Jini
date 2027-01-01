import { afterEach, describe, expect, it } from 'vitest';
import { agentCapabilities } from '../runtime-state.js';
import { AGENT_DEFS, agentSupportsSubagents, getAgentDef, runtimeSupportsExternalTools, runtimeSupportsSubagents } from '../registry.js';

// `agentCapabilities` is process-global, so a probe result set by one test would
// otherwise decide what argv a later one builds.
afterEach(() => {
  agentCapabilities.delete('claude');
});

describe('registry', () => {
  it('exposes a non-empty catalog of built-in agent defs', () => {
    expect(AGENT_DEFS.length).toBeGreaterThan(20);
    expect(AGENT_DEFS.map(def => def.id)).not.toContain('copilot');
  });

  it('has no duplicate ids in the built-in catalog', () => {
    const ids = AGENT_DEFS.map((def) => def.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every def has the minimum required RuntimeAgentDef shape', () => {
    for (const def of AGENT_DEFS) {
      expect(typeof def.id).toBe('string');
      expect(def.id.length).toBeGreaterThan(0);
      expect(typeof def.name).toBe('string');
      expect(typeof def.bin).toBe('string');
      expect(Array.isArray(def.versionArgs)).toBe(true);
      expect(Array.isArray(def.fallbackModels)).toBe(true);
      expect(typeof def.buildArgs).toBe('function');
      expect(typeof def.streamFormat).toBe('string');
    }
  });

  it('getAgentDef finds a known agent by id', () => {
    const claude = getAgentDef({ id: 'claude' });
    expect(claude?.id).toBe('claude');
    expect(claude?.bin).toBe('claude');
  });

  it('getAgentDef returns null for an unknown id', () => {
    expect(getAgentDef({ id: 'not-a-real-agent' })).toBeNull();
  });

  it('claude buildArgs composes stream-json argv', () => {
    const claude = getAgentDef({ id: 'claude' })!;
    const args = claude.buildArgs({ prompt: 'hello', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'sonnet' }, runtimeContext: {} });
    expect(args).toContain('--model');
    expect(args).toContain('sonnet');
    expect(args).toContain('--output-format');
  });

  it('claude offers the picker levels its CLI accepts', () => {
    // `claude --effort` reports these five when handed an unknown level: low,
    // medium, high, xhigh and max. The set differs from codex's on both ends, so
    // it must not be shared with it; the picker offers low through xhigh only.
    const claude = getAgentDef({ id: 'claude' })!;
    expect(claude.reasoningOptions?.map((option) => option.id))
      .toEqual(['low', 'medium', 'high', 'xhigh']);
  });

  it('claude passes --effort only once the probe has seen the flag', () => {
    // Older builds exit 1 on an unknown option, which kills the chat rather
    // than degrading it — same reason `--include-partial-messages` is gated.
    const claude = getAgentDef({ id: 'claude' })!;
    agentCapabilities.set('claude', {});
    expect(claude.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { reasoning: 'high' }, runtimeContext: {} })).not.toContain('--effort');

    agentCapabilities.set('claude', { effort: true });
    const args = claude.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { reasoning: 'high' }, runtimeContext: {} });
    expect(args.slice(args.indexOf('--effort'), args.indexOf('--effort') + 2))
      .toEqual(['--effort', 'high']);
  });

  it('claude names its default level for a legacy or foreign level and delegates an unconfigured launch', () => {
    const claude = getAgentDef({ id: 'claude' })!;
    agentCapabilities.set('claude', { effort: true });
    const effortOf = (options: Record<string, unknown>) => {
      const args = claude.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options, runtimeContext: {} });
      return args.slice(args.indexOf('--effort'), args.indexOf('--effort') + 2);
    };
    expect(effortOf({ reasoning: 'default' })).toEqual(['--effort', 'medium']);
    // 'minimal' is one of codex's levels; reaching the CLI it would warn on
    // stderr and run at the default, looking like the setting had applied.
    expect(effortOf({ reasoning: 'minimal' })).toEqual(['--effort', 'medium']);
    expect(effortOf({})).toEqual(['--effort', 'medium']);
    expect(effortOf({ capabilities: { effort: true } })).toEqual([]);
    expect(effortOf({ model: 'claude-sonnet-4-5' })).toEqual(['--effort', 'high']);
    expect(effortOf({ model: 'claude-fable-5-2' })).toEqual(['--effort', 'medium']);
    expect(effortOf({ reasoning: 'max', model: 'claude-opus-4-7' })).toEqual(['--effort', 'xhigh']);
  });

  it('the amr def declares supportsCustomModel: false (ACP-driven model selection)', () => {
    const amr = getAgentDef({ id: 'amr' })!;
    expect(amr.supportsCustomModel).toBe(false);
    expect(amr.streamFormat).toBe('acp-json-rpc');
  });

  describe('runtimeSupportsExternalTools', () => {
    it('is true only when externalMcpInjection is declared', () => {
      expect(runtimeSupportsExternalTools({ def: { externalMcpInjection: 'claude-mcp-json' } })).toBe(true);
      expect(runtimeSupportsExternalTools({ def: {} })).toBe(false);
    });

    // Locks in the exact split this session's picker fix depends on, derived from the real defs
    // rather than a hardcoded id list — if a def gains or loses `externalMcpInjection` this test
    // moves with it instead of silently drifting stale.
    it('splits the built-in defs into the known tool-capable and tool-less sets', () => {
      const toolLess = AGENT_DEFS
        .filter((def) => !runtimeSupportsExternalTools({ def: def }))
        .map((def) => def.id)
        .sort();
      const toolCapable = AGENT_DEFS
        .filter((def) => runtimeSupportsExternalTools({ def: def }))
        .map((def) => def.id)
        .sort();

      expect(toolLess).toEqual(
        ['aider', 'amp', 'crush', 'cursor-agent', 'deepseek', 'droid', 'grok-build', 'pi', 'qoder', 'qwen'].sort(),
      );
      expect(toolCapable.length).toBe(AGENT_DEFS.length - toolLess.length);
      expect(toolCapable).toContain('claude');
      // antigravity moved from tool-less to tool-capable once its stdio MCP server can be
      // statically pre-registered and reached via inherited env (`'env-passthrough'`) — see
      // `defs/antigravity.ts`'s own doc for the live evidence behind the move.
      expect(toolCapable).toContain('antigravity');
    });
  });
  describe('runtimeSupportsSubagents', () => {
    it('is true only when the def declares supportsSubagents: true', () => {
      expect(runtimeSupportsSubagents({ def: { supportsSubagents: true } })).toBe(true);
      expect(runtimeSupportsSubagents({ def: { supportsSubagents: false } })).toBe(false);
      expect(runtimeSupportsSubagents({ def: {} })).toBe(false);
    });

    // Derived from the real defs: only Claude Code's native Task/Agent tool is declared today.
    it('declares native subagents on claude only among the built-in defs', () => {
      expect(AGENT_DEFS.filter((def) => runtimeSupportsSubagents({ def })).map((def) => def.id)).toEqual(['claude']);
    });

    it('resolves by agent id through the registry, unknown ids unsupported', () => {
      expect(agentSupportsSubagents({ agentId: 'claude' })).toBe(true);
      expect(agentSupportsSubagents({ agentId: 'codex' })).toBe(false);
      expect(agentSupportsSubagents({ agentId: 'no-such-agent' })).toBe(false);
    });

    it('uses an injected lookup instead of the package registry', () => {
      const seen: string[] = [];
      const getDef = ({ id }: { id: string }) => { seen.push(id); return id === 'host-cli' ? { supportsSubagents: true } : null; };
      expect(agentSupportsSubagents({ agentId: 'host-cli' }, { getDef })).toBe(true);
      expect(agentSupportsSubagents({ agentId: 'claude' }, { getDef })).toBe(false);
      expect(seen).toEqual(['host-cli', 'claude']);
    });
  });
});
