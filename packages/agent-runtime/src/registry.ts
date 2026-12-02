/**
 * @module registry
 *
 * The static `AGENT_DEFS` catalog (the built-in CLI adapters), a
 * dup-id guard, and `getAgentDef(id)` lookup.
 *
 * Ported from OD's `apps/daemon/src/runtimes/registry.ts`. Per the
 * task's explicit scope ("`registry.ts` → `AGENT_DEFS` array + dup-id
 * guard + `getAgentDef(id)`"), the origin's `readLocalAgentProfileDefs`
 * local-profile-file loader is deliberately NOT ported here — it reads a
 * product-prefixed config-path override env var, falls back to a
 * product-branded default path under the user's home dir, reads a
 * product-prefixed data-dir env var, and depends on OD's daemon-level
 * sandbox-runtime-config subsystem (out of this package's charter
 * entirely; see `archived provenance ledger` for the exact original names). The registered
 * catalog contains only built-in definitions, with no local-profile merge. A future task
 * can reintroduce a de-branded, sandbox-free local-profile loader as an
 * injected port if a consumer needs it. See `archived provenance ledger`.
 */
import { aiderAgentDef } from './defs/aider/index.js';
import { ampAgentDef } from './defs/amp/index.js';
import { amrAgentDef } from './defs/amr/index.js';
import { antigravityAgentDef } from './defs/antigravity/index.js';
import { auggieAgentDef } from './defs/auggie/index.js';
import { claudeAgentDef } from './defs/claude/index.js';
import { clineAgentDef } from './defs/cline/index.js';
import { codebuddyAgentDef } from './defs/codebuddy/index.js';
import { codexAgentDef } from './defs/codex/index.js';
import { crushAgentDef } from './defs/crush/index.js';
import { cursorAgentDef } from './defs/cursor-agent/index.js';
import { deepseekAgentDef } from './defs/deepseek/index.js';
import { devinAgentDef } from './defs/devin/index.js';
import { droidAgentDef } from './defs/droid/index.js';
import { gooseAgentDef } from './defs/goose/index.js';
import { grokBuildAgentDef } from './defs/grok-build/index.js';
import { hermesAgentDef } from './defs/hermes/index.js';
import { kiloAgentDef } from './defs/kilo/index.js';
import { kimiAgentDef } from './defs/kimi/index.js';
import { kiroAgentDef } from './defs/kiro/index.js';
import { mimoAgentDef } from './defs/mimo/index.js';
import { opencodeAgentDef } from './defs/opencode/index.js';
import { piAgentDef } from './defs/pi/index.js';
import { qoderAgentDef } from './defs/qoder/index.js';
import { qwenAgentDef } from './defs/qwen/index.js';
import { reasonixAgentDef } from './defs/reasonix/index.js';
import { traeCliAgentDef } from './defs/trae-cli/index.js';
import { vibeAgentDef } from './defs/vibe/index.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

export const AGENT_DEFS: RuntimeAgentDef[] = [
  amrAgentDef,
  claudeAgentDef,
  codexAgentDef,
  devinAgentDef,
  opencodeAgentDef,
  hermesAgentDef,
  traeCliAgentDef,
  grokBuildAgentDef,
  kimiAgentDef,
  cursorAgentDef,
  qwenAgentDef,
  // Gemini CLI retired 2026-10-06; Antigravity (agy) is the Google CLI path.
  qoderAgentDef,
  ampAgentDef,
  piAgentDef,
  kiroAgentDef,
  kiloAgentDef,
  vibeAgentDef,
  deepseekAgentDef,
  aiderAgentDef,
  antigravityAgentDef,
  reasonixAgentDef,
  codebuddyAgentDef,
  mimoAgentDef,
  clineAgentDef,
  gooseAgentDef,
  auggieAgentDef,
  crushAgentDef,
  droidAgentDef,
];

const ids = new Set<string>();
for (const def of AGENT_DEFS) {
  if (ids.has(def.id)) {
    throw new Error(`Duplicate agent definition id: ${def.id}`);
  }
  ids.add(def.id);
}

export function getAgentDef({ id }: { id: string }, _optional: Record<string, never> = {}): RuntimeAgentDef | null {
  return AGENT_DEFS.find((a) => a.id === id) || null;
}

/**
 * Whether a caller can inject external MCP servers (the host application's or this engine's own
 * tools) into a session run by this
 * def, per its own `externalMcpInjection` declaration (`types.ts`'s own doc names the six wired
 * strategies and the defs that leave the field `undefined` because the CLI has no mechanism to
 * receive one — `aider`, `amp`, `crush`, `cursor-agent`, `deepseek`, `droid`,
 * `grok-build`, `pi`, `qoder`, and `qwen` today, each documenting why in its own def file).
 *
 * This is the single seam a tool-availability UI (e.g. the chat runtime picker's "No tools" badge)
 * should read instead of hardcoding a runtime-id list: that list goes stale the moment a def gains
 * or loses `externalMcpInjection`, whereas every caller of this function tracks the def
 * automatically. Changing which runtimes support tools is a one-def-field edit; no caller of this
 * function needs to change.
 *
 * @complexity Time/space: O(1).
 */
export function runtimeSupportsExternalTools({ def }: { def: Pick<RuntimeAgentDef, 'externalMcpInjection'> }, _optional: Record<string, never> = {}): boolean {
  return def.externalMcpInjection !== undefined;
}

/**
 * Whether this def's CLI has a native subagent tool, per its own `supportsSubagents` declaration.
 * The single seam a host reads before steering a run toward delegation or rendering a
 * subagent preference toggle; never inferred from a runtime id list or model name.
 *
 * @complexity Time/space: O(1).
 */
export function runtimeSupportsSubagents({ def }: { def: Pick<RuntimeAgentDef, 'supportsSubagents'> }, _optional: Record<string, never> = {}): boolean {
  return def.supportsSubagents === true;
}

/**
 * {@link runtimeSupportsSubagents} by agent id through the registry. An unknown id is unsupported.
 * `getDef` defaults to this package's {@link getAgentDef}; a host with its own runtime registry
 * passes its lookup so both resolve the same def.
 *
 * @complexity Time/space: O(n) for n registered defs (one lookup).
 */
export function agentSupportsSubagents(
  { agentId }: { agentId: string },
  { getDef = getAgentDef }: { getDef?: (input: { id: string }) => Pick<RuntimeAgentDef, 'supportsSubagents'> | null } = {},
): boolean {
  const def = getDef({ id: agentId });
  return def !== null && runtimeSupportsSubagents({ def });
}

/**
 * Whether this def's `buildArgs` honors `RuntimeBuildOptions.chromeIntegration`, per its own
 * `supportsChromeIntegration` declaration. Same seam shape as {@link runtimeSupportsSubagents}.
 *
 * @complexity Time/space: O(1).
 */
export function runtimeSupportsChromeIntegration({ def }: { def: Pick<RuntimeAgentDef, 'supportsChromeIntegration'> }, _optional: Record<string, never> = {}): boolean {
  return def.supportsChromeIntegration === true;
}

/**
 * {@link runtimeSupportsChromeIntegration} by agent id; same lookup contract as {@link agentSupportsSubagents}.
 *
 * @complexity Time/space: O(n) for n registered defs (one lookup).
 */
export function agentSupportsChromeIntegration(
  { agentId }: { agentId: string },
  { getDef = getAgentDef }: { getDef?: (input: { id: string }) => Pick<RuntimeAgentDef, 'supportsChromeIntegration'> | null } = {},
): boolean {
  const def = getDef({ id: agentId });
  return def !== null && runtimeSupportsChromeIntegration({ def });
}

/** Published built-in catalog; the host registry uses these same definitions. */
export const BASE_AGENT_DEFS = AGENT_DEFS;
