import { isDeepStrictEqual } from 'node:util';
import { redactSecrets } from '@jini-ai/core';
import type { PluginCallScope, PluginCredentialGrant, PluginStdioPorts, PluginStdioRequest, PluginStdioRevision, PluginStdioLaunch, PluginStdioSession } from './plugin-stdio-ports.js';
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

type SessionInput = { scope: PluginCallScope; launch: PluginStdioLaunch };
const IDLE_SESSION_MS = 30_000;
type IdleSession = SessionInput & { session: PluginStdioSession; expiresAt: number; timer: ReturnType<typeof setTimeout> };

function createIdleSession() {
  let idle: IdleSession | undefined;
  function take() {
    const previous = idle;
    idle = undefined;
    if (previous) clearTimeout(previous.timer);
    return previous;
  }
  async function close() {
    await take()?.session.close({});
  }
  async function checkout(input: SessionInput, open: PluginStdioPorts['open'], recheck: () => Promise<void>) {
    const previous = take();
    if (!previous) return open(input);
    // A busy event loop can delay cleanup beyond the idle deadline.
    if (performance.now() < previous.expiresAt &&
        sameScope({ a: previous.scope, b: input.scope }) && isDeepStrictEqual(previous.launch, input.launch)) {
      return previous.session;
    }
    await previous.session.close({});
    // The replacement may have been cancelled or disabled while closing the old child.
    await recheck();
    return open(input);
  }
  async function retain(input: SessionInput, session: PluginStdioSession) {
    // Overlapping calls each own their child. Retain at most one idle child.
    if (idle) return session.close({});
    const timer = setTimeout(() => {
      // Background cleanup has no caller to report errors to, and they may contain secrets.
      void close().catch(() => {});
    }, IDLE_SESSION_MS);
    timer.unref();
    idle = { ...input, session, timer, expiresAt: performance.now() + IDLE_SESSION_MS };
  }
  return { checkout, retain, close };
}

/** Host-only caller over the existing federation transport. By default one child is used
 * per call. An opt-in read must still resolve its own grant and match the child's full launch.
 * Bind resolveRevision to the lifecycle's selected, active, trusted installed revision.
 */
export function createPluginStdioCaller(required: PluginStdioPorts, options: {
  /** Admit only trusted, read-only tools whose credentials may live across calls. */
  canReuseReadOnly?: (scope: PluginCallScope) => boolean;
} = {}) {
  const idle = createIdleSession();
  let generation = 0;
  async function closeIdleSession() {
    generation++;
    try {
      await idle.close();
    } catch {
      throw new Error('Plugin request failed');
    }
  }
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
  async function runSession(input: PluginStdioRequest, prepared: SessionInput, reuse: boolean, started: number) {
    const { scope, launch } = prepared;
    const open = (request: SessionInput) => {
      input.signal.throwIfAborted();
      return required.open(request);
    };
    const session = await (reuse ? idle.checkout(prepared, open, () => verifyLaunch(prepared)) : open(prepared));
    let keep = false;
    try {
      input.signal.throwIfAborted();
      const result = await session.callTool({ name: scope.tool, arguments: input.arguments }, { signal: input.signal });
      await verifyLaunch(prepared);
      input.signal.throwIfAborted();
      const scrubbed = scrubResult({ value: result, env: launch.env });
      keep = reuse && started === generation;
      return scrubbed;
    } finally {
      if (keep) await idle.retain(prepared, session);
      else await session.close({});
    }
  }
  async function verifyLaunch({ scope, launch }: SessionInput) {
    const current = await requireRevision({ ports: required, scope });
    if (current.packageRoot !== launch.cwd) throw new Error('Revision changed');
  }
  async function call(input: PluginStdioRequest, callOptions: { grant?: PluginCredentialGrant } = {}): Promise<unknown> {
    try {
      const started = generation;
      input.signal.throwIfAborted();
      const scope = callScope(input);
      const revision = await requireRevision({ ports: required, scope });
      const entryPath = Object.hasOwn(revision.entries, scope.server) ? revision.entries[scope.server] : undefined;
      if (!entryPath) throw new Error('Server refused');
      const entry = await required.assertContained({ packageRoot: revision.packageRoot, entryPath });
      const env = await consumeGrant({ ...callOptions, scope });
      // Credential grants may not replace the module chosen by the trusted runtime configuration.
      if (Object.keys(env).some(name => name.toUpperCase() === 'JINI_PLUGIN_MCP_MODULE')) throw new Error('Runtime module override refused');
      input.signal.throwIfAborted();
      const prepared = { scope, launch: { command: required.runtime.command, args: [entry],
        cwd: revision.packageRoot, env: { ...env }, launchEnv: { ...required.runtime.launchEnv } } };
      await verifyLaunch(prepared);
      input.signal.throwIfAborted();
      const reuse = started === generation && options.canReuseReadOnly?.(scope) === true;
      return await runSession(input, prepared, reuse, started);
    } catch {
      // Upstream and cleanup errors can echo credentials; never attach them as a cause.
      throw new Error('Plugin request failed');
    }
  }
  return { issueCredentialGrant, call, closeIdleSession };
}
