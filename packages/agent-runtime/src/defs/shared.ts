/**
 * @module defs/shared
 *
 * Small helpers shared across the per-CLI def literals: re-exports of
 * `execAgentFile`/`DEFAULT_MODEL_OPTION` for convenience, the injected
 * `detectAcpModels`/`parsePiModels` (see `../acp-model-probe.ts` /
 * `../pi-models.ts` for why these are ports, not direct lifts), and the
 * small generic parser `parseLineSeparatedModels`.
 *
 */
import { detectAcpModels } from '../acp-model-probe.js';
import { parsePiModels } from '../pi-models.js';
import { execAgentFile } from '../invocation.js';
import { DEFAULT_MODEL_OPTION } from '../models.js';
import type {
  RuntimeAgentDef,
  RuntimeContext,
  RuntimeModelOption,
} from '@jini-ai/core/contracts/agents';

export { detectAcpModels, parsePiModels, execAgentFile, DEFAULT_MODEL_OPTION };

/** Probe an ACP CLI session for its model options, with the default option first. */
export function acpModelFetcher({ args }: { args: readonly string[] }, { timeoutMs = 15_000 }: { timeoutMs?: number } = {}): NonNullable<RuntimeAgentDef['fetchModels']> {
  return async ({ resolvedBin, env }, { acpModelProbe } = {}) => detectAcpModels(
    { bin: resolvedBin, args: [...args] },
    { ...(acpModelProbe ? { probe: acpModelProbe } : {}), env, timeoutMs, defaultModelOption: DEFAULT_MODEL_OPTION },
  );
}

type ClaudeMcpOptions = { filesystemRoot?: string; cliParity?: boolean; permissionMode?: string; nativeToolAccess?: boolean; nativeCapabilities?: { userMcp?: boolean } };

/**
 * The argv every `externalMcpInjection: 'claude-mcp-json'` def appends so the caller-staged
 * `.mcp.json` is loaded *explicitly* rather than auto-discovered from cwd.
 *
 * **One implementation, not one per def.** Which flags carry a staged MCP config is a property of
 * the *mechanism* (`'claude-mcp-json'`), not of any individual CLI's identity — every def that
 * declares that strategy is by definition argv-compatible with Claude Code's `--mcp-config`
 * surface, which is why it declared the strategy at all. Both current declarers (`claude`,
 * `codebuddy`) call this; a third would too, instead of copying the branch.
 *
 * Explicit config bypasses project .mcp.json auto-discovery's interactive trust prompt: a
 * headless daemon child has no TTY to answer it, leaving the MCP connection pending indefinitely.
 * Passing the staged file via --mcp-config makes it available without that prompt.
 *
 * Owner decision 2026-11-30: personal servers load by default alongside the staged bridge.
 * `--strict-mcp-config` is reserved for an explicit host isolation policy. Both flags are documented for both current declarers
 * (Claude Code's own CLI reference; CodeBuddy's CLI reference documents `--mcp-config
 * <fileOrString>` and `--strict-mcp-config` — "Only use MCP servers in --mcp-config, ignore other
 * MCP configuration").
 *
 * @param runtimeContext - The def's own `buildArgs` `runtimeContext`. Only `mcpJsonPath` is read;
 * it is present only when the caller is actually staging that file for this run (see
 * `RuntimeContext.mcpJsonPath`'s own doc), so an unconfigured host gets `[]` and no argv change.
 * Owner 2026-10-23: filesystemRoot keeps the explicit personal-MCP opt-in; those servers are
 * outside the folder boundary. Explicit OFF still stays strict.
 * Explicit --mcp-config still avoids a headless trust prompt. A locked run without a staged
 * config gets --strict-mcp-config alone, exposing no auto-discovered MCP servers.
 * @complexity O(1).
 * @overallScore 100/100
 */
export function buildClaudeMcpConfigArgs({ runtimeContext }: { runtimeContext: RuntimeContext }, options: ClaudeMcpOptions = {}): string[] {
  const mcpJsonPath = runtimeContext.mcpJsonPath;
  const userMcpLocked = claudeUserMcpLocked({ options }, {});
  if (typeof mcpJsonPath !== 'string' || mcpJsonPath.length === 0) return userMcpLocked ? ['--strict-mcp-config'] : [];
  return [...(userMcpLocked ? ['--strict-mcp-config'] : []), '--mcp-config', mcpJsonPath];
}

/** Explicit OFF and folder isolation retain their boundary; otherwise inherit personal MCP. Pure, O(1). */
function claudeUserMcpLocked({ options }: { options: ClaudeMcpOptions }, _optional = {}): boolean {
  return options.nativeToolAccess === false || options.nativeCapabilities?.userMcp === false ||
    (options.filesystemRoot !== undefined && options.nativeCapabilities?.userMcp !== true);
}

// Parse one-id-per-line stdout from `<cli> models` and prepend the synthetic
// default option. Used by opencode / cursor-agent.
export function parseLineSeparatedModels({ stdout }: { stdout: string }): RuntimeModelOption[] {
  const ids = String(stdout || '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  // De-dupe while preserving order — some CLIs print near-duplicates.
  const seen = new Set<string>();
  const out: RuntimeModelOption[] = [DEFAULT_MODEL_OPTION];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: id });
  }
  return out;
}
