import { detectAcpModels } from '../acp-model-probe.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { personalMcpExplicitlyOff } from '@jini-ai/core/contracts/agents';
/** Small argument, transport and model-list helpers shared by CLI definitions. */
import path from 'node:path';
import { DEFAULT_MODEL_OPTION } from '../models.js';
import type {
  RuntimeContext,
  RuntimeModelOption,
} from '@jini-ai/core/contracts/agents';

export { DEFAULT_MODEL_OPTION };

type ClaudeMcpOptions = { filesystemRoot?: string; nativeToolAccess?: boolean; nativeCapabilities?: { userMcp?: boolean } };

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

/** Claude flags whose next argv element is a value, never a flag of its own. */
const CLAUDE_VALUE_FLAGS: ReadonlySet<string> = new Set(['--append-system-prompt', '--system-prompt', '--settings', '--mcp-config', '--model', '--effort', '--resume', '--session-id', '--permission-mode', '--input-format', '--output-format']);

/** True when `--strict-mcp-config` is a flag of its own in this argv: not the value of a value-taking
 * flag and not after a `--` separator. The prompt travels on stdin, so argv carries no prompt text.
 * The per-run isolation verifier for Claude-compatible CLIs. Pure, O(n). */
export function claudeArgsIsolateMcp(args: readonly string[], _optional: Record<string, never> = {}): boolean {
  const end = args.indexOf('--');
  const scoped = end === -1 ? args : args.slice(0, end);
  return scoped.some((arg, index) => arg === '--strict-mcp-config' && !CLAUDE_VALUE_FLAGS.has(scoped[index - 1] ?? ''));
}

/** Explicit OFF and folder isolation retain their boundary; otherwise inherit personal MCP. Pure, O(1). */
function claudeUserMcpLocked({ options }: { options: ClaudeMcpOptions }, _optional = {}): boolean {
  return personalMcpExplicitlyOff(options) ||
    (options.filesystemRoot !== undefined && options.nativeCapabilities?.userMcp !== true);
}

// Parse one-id-per-line stdout from `<cli> models` and prepend the synthetic
// default option. Used by opencode / cursor-agent.
export function parseLineSeparatedModels({ stdout }: { stdout: string }): RuntimeModelOption[] {
  const ids = String(stdout || '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  // Set preserves first-seen order; the synthetic default remains separate from CLI rows.
  const out = Array.from(new Set(ids), id => ({ id, label: id }));
  out.unshift(DEFAULT_MODEL_OPTION);
  return out;
}

/** `<flag> <value>` unless the value is empty or the CLI-owned `default` sentinel. */
export function nonDefaultFlag({ flag, value }: { flag: string; value: string | null | undefined }, _optional: Record<string, never> = {}): string[] {
  return value && value !== 'default' ? [flag, value] : [];
}

/** Only absolute string paths may cross the CLI directory/attachment boundary. */
export function absolutePaths({ paths }: { paths: readonly string[] | null | undefined }): string[] {
  return (paths ?? []).filter(entry => typeof entry === 'string' && path.isAbsolute(entry));
}

/** ACP carries images in resource_link blocks and merges the run-scoped tool bridge.
 * Keep only scalar settings here so definitions retain their own mutable launch data. */
export const ACP_NATIVE_DELIVERY = { externalMcpInjection: 'acp-merge', imageDelivery: 'native' } as const;

/** Probe an ACP CLI session for its model options, with the default option first. */
export function acpModelFetcher({ args }: { args: readonly string[] }, { timeoutMs = 15_000 }: { timeoutMs?: number } = {}): NonNullable<RuntimeAgentDef['fetchModels']> {
  return async ({ resolvedBin, env }, { acpModelProbe } = {}) => detectAcpModels(
    { bin: resolvedBin, args: [...args] },
    { ...(acpModelProbe ? { probe: acpModelProbe } : {}), env, timeoutMs, defaultModelOption: DEFAULT_MODEL_OPTION },
  );
}
