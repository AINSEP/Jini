import { redactSecrets } from '@jini-ai/core';
import type { PluginCallScope, PluginCredentialGrant, PluginStdioPorts, PluginStdioRequest, PluginStdioRevision } from './plugin-stdio-ports.js';
export type * from './plugin-stdio-ports.js';
type GrantRecord = { scope: PluginCallScope; credentialRef: string };

function callScope(required: PluginCallScope, _optional = {}): PluginCallScope {
  const { workspaceId, pluginId, archiveDigest, server, tool } = required;
  return Object.freeze({ workspaceId, pluginId, archiveDigest, server, tool });
}
function sameScope(required: { a: PluginCallScope; b: PluginCallScope }, _optional = {}): boolean {
  return Object.keys(required.a).every(key => required.a[key as keyof PluginCallScope] === required.b[key as keyof PluginCallScope]);
}
async function requireRevision(required: { ports: PluginStdioPorts; scope: PluginCallScope }, _optional = {}): Promise<PluginStdioRevision> {
  const revision = await required.ports.resolveRevision({ scope: required.scope });
  if (!revision || revision.pluginId !== required.scope.pluginId || revision.archiveDigest !== required.scope.archiveDigest) throw new Error('Revision refused');
  return revision;
}
// Hosts prefix credential names with service identifiers, so guessing from name segments
// can miss vault values. Only these known settings may remain readable.
const READABLE_SETTINGS: ReadonlySet<string> = new Set(['NODE_ENV', 'LANG']);

/** Scrub decoded strings and keys so escaped credentials cannot bypass exact matching. */
function scrubResult(required: { value: unknown; env: Readonly<Record<string, string>> }, _optional = {}): unknown {
  if (required.value === undefined) return undefined;
  // A grant can mix credentials with settings like NODE_ENV. Treating every setting as a
  // substring secret erases ordinary words and paths from otherwise useful tool output.
  const exactSecrets = Object.entries(required.env)
    .filter(([name, value]) => value.length > 0 && !READABLE_SETTINGS.has(name))
    .map(([, value]) => value);
  return JSON.parse(JSON.stringify(required.value).replace(/"(?:[^"\\]|\\.)*"/g, literal => JSON.stringify(
    redactSecrets({ input: JSON.parse(literal) as string }, { exactSecrets, policy: 'exact-only' }),
  )));
}

/** Host-only caller over the existing federation transport. A separate child per call prevents
 * one call's bearer surviving into a later call on a cached session. No catalog or tool view is created.
 * Bind resolveRevision to the lifecycle's selected, active, trusted installed revision.
 */
export function createPluginStdioCaller(required: PluginStdioPorts, _optional: Record<string, never> = {}) {
  const grants = new WeakMap<PluginCredentialGrant, GrantRecord>();
  function issueCredentialGrant(input: GrantRecord, _options = {}): PluginCredentialGrant {
    const grant = Object.freeze(Object.create(null)) as PluginCredentialGrant;
    grants.set(grant, { scope: callScope(input.scope), credentialRef: input.credentialRef });
    return grant;
  }
  async function consumeGrant(input: { grant?: PluginCredentialGrant; scope: PluginCallScope }, _options = {}) {
    if (!input.grant) return {};
    const record = grants.get(input.grant);
    // Consume before any async boundary: concurrent attempts must never share a bearer.
    grants.delete(input.grant);
    if (!record || !sameScope({ a: record.scope, b: input.scope })) throw new Error('Grant refused');
    return required.credentialEnv({ scope: input.scope, credentialRef: record.credentialRef });
  }
  async function call(input: PluginStdioRequest, options: { grant?: PluginCredentialGrant } = {}): Promise<unknown> {
    try {
      input.signal.throwIfAborted();
      const scope = callScope(input);
      const revision = await requireRevision({ ports: required, scope });
      const entryPath = Object.hasOwn(revision.entries, scope.server) ? revision.entries[scope.server] : undefined;
      if (!entryPath) throw new Error('Server refused');
      const entry = await required.assertContained({ packageRoot: revision.packageRoot, entryPath });
      const env = await consumeGrant({ ...options, scope });
      // Credential grants may not replace the module chosen by the trusted runtime configuration.
      if (Object.keys(env).some(name => name.toUpperCase() === 'JINI_PLUGIN_MCP_MODULE')) throw new Error('Runtime module override refused');
      input.signal.throwIfAborted();
      const fresh = await requireRevision({ ports: required, scope });
      if (fresh.packageRoot !== revision.packageRoot) throw new Error('Revision changed');
      input.signal.throwIfAborted();
      const session = await required.open({ scope, launch: { command: required.runtime.command, args: [entry],
        cwd: revision.packageRoot, env, launchEnv: required.runtime.launchEnv } });
      try {
        input.signal.throwIfAborted();
        const result = await session.callTool({ name: scope.tool, arguments: input.arguments }, { signal: input.signal });
        const current = await requireRevision({ ports: required, scope });
        if (current.packageRoot !== revision.packageRoot) throw new Error('Revision changed');
        input.signal.throwIfAborted();
        return scrubResult({ value: result, env });
      } finally { await session.close({}); }
    } catch {
      // Upstream and cleanup errors can echo credentials; never attach them as a cause.
      throw new Error('Plugin request failed');
    }
  }
  return { issueCredentialGrant, call };
}
