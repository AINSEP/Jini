import { assertMcpServerName, type RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { McpLaunchSpec, PlanContext } from './install.js';
import { installOwnedJsonAgent, type OwnedJsonInstallFiles } from './owned-json-install.js';

type Pad = Record<string, never>;
export type InheritedMcpPreparation = (required: { agentId: string; allowed: boolean }, optional?: Pad) => Promise<void>;

/** Create the existing assistant host's `mcp.prepare` hook for inherited-environment delivery.
 * Extracted from a host's CLI launch preparation: temporary-config engines need no persistent install.
 * Only static launch data is captured here; the executor remains the sole owner of run credentials.
 * `serverName` is the key written into the CLI's settings file, which other apps share: give each host its own,
 * and give the executor's `mcpServerName` the same value so the run's permission grant names this server.
 * An entry under another name is never changed or removed.
 * @returns An awaited preflight hook; refusal or install failure prevents run creation/spawn.
 * @throws Error for a `serverName` a CLI could not carry, when the hook is created.
 * @complexity O(launch bytes) to capture, then O(config bytes) in the existing owned installer.
 */
export function createInheritedMcpPreparation(
  { getDef, launch, ctx, files }: {
    getDef: (required: { id: string }, optional?: Pad) => Pick<RuntimeAgentDef, 'externalMcpInjection'> | null;
    launch: { command: string; args?: readonly string[]; env?: Readonly<Record<string, string>> };
    ctx: Omit<PlanContext, 'serverName'>;
    files: OwnedJsonInstallFiles;
  },
  { install = installOwnedJsonAgent, serverName = 'jini' }: { install?: typeof installOwnedJsonAgent; serverName?: string } = {},
): InheritedMcpPreparation {
  assertMcpServerName({ name: serverName });
  // Hosts often reuse mutable launch objects. Never capture later per-run credentials by reference.
  const spec: McpLaunchSpec = { command: launch.command, args: [...(launch.args ?? [])], env: { ...launch.env } };
  const context: PlanContext = { ...ctx, serverName };
  return async ({ agentId, allowed }, _optional = {}) => {
    const def = getDef({ id: agentId });
    if (!def) throw new Error('Unknown agent runtime for MCP preparation.');
    if (def.externalMcpInjection !== 'env-passthrough') return;
    if (allowed !== true) throw new Error('This agent needs approval before installing its MCP connector in personal settings.');
    await install({ agentId, allowed, spec: { ...spec, args: [...spec.args], env: { ...spec.env } }, ctx: { ...context }, files });
  };
}
