/**
 * @file Probe one saved hosted MCP server: resolve its credentials through the host's bound store read,
 * connect once, list and describe its tools, then close. Local commands require an explicit host port: a verification
 * port or a stdio session factory. Neither probe invokes a tool. OAuth resolution inside the store read can refresh and persist a grant, so a probe is
 * not read-only. Failures are typed kinds; the host owns statuses, response bodies, copy and links.
 */
import type { ExternalMcpConfigFailure, ExternalMcpServerConfig, ExternalMcpServerRecord, ExternalMcpServerRepoPort } from "@jini-ai/core/contracts/hosted-mcp";
import type { UUID } from "@jini-ai/core/primitives";
import { McpAuthFailedError, McpProtocolError } from "../mcp-protocol.js";
import type { McpHttpLaunchSpec, McpSessionPort } from "../ports.js";
import { describeRemoteToolSurface } from "../trust.js";
import type { ResolvedFederatedConnection } from "../config.js";
import { redactSecrets } from "@jini-ai/core";
import { listToolsWithin } from "../list-tools-deadline.js";
import { resolveExternalMcpAuthMode, resolveExternalMcpOAuthStatus } from "./auth.js";
import { verifySavedStdio, type ExternalMcpStdioVerification } from "./probe-stdio.js";
export type { ExternalMcpStdioVerification } from "./probe-stdio.js";
import { toResolvedFederatedConnections } from "./store-config.js";

/** Injectable session factory — the seam a test scripts instead of opening a real socket, so the
 *  protocol code under test is the real thing, not a second hand-rolled fake of it. */
export type ExternalMcpProbeSessionFactory = (
  required: { spec: McpHttpLaunchSpec; requestTimeoutMs: number },
  optional?: Record<string, never>,
) => Promise<McpSessionPort>;

/** @agent-note Host-wired. `readEnabledConfigs` is the host's already-bound hosted-store read (its vault,
 *  credential policy and settings link applied), so credential resolution is never re-implemented here. */
export interface ExternalMcpProbePorts {
  readonly repo: Pick<ExternalMcpServerRepoPort, "findByServerId">;
  readonly readEnabledConfigs: (required: { workspaceId: UUID }) => Promise<{
    readonly configs: readonly ExternalMcpServerConfig[];
    readonly failures: readonly ExternalMcpConfigFailure[];
  }>;
  /** One handshake bounded by the connection's own `connectTimeoutMs` (the session is closed right after one `listTools`). */
  readonly connect: ExternalMcpProbeSessionFactory;
  readonly stdio?: ExternalMcpStdioVerification;
  readonly connectStdio?: ((required: { connection: ResolvedFederatedConnection }) => Promise<McpSessionPort>) | undefined;
}

/** Why a probe did not list tools. `stage` separates the record-level refusal from the defensive launch-shape check. */
export type ExternalMcpProbeFailure =
  | { readonly kind: "unknown_server" }
  | { readonly kind: "local_command"; readonly stage: "record" | "launch" }
  | { readonly kind: "stdio_failure"; readonly reason: string; readonly timeout: boolean }
  | { readonly kind: "disabled" }
  | { readonly kind: "reauth_required"; readonly stage: "stored"; readonly label: string | null }
  | { readonly kind: "reauth_required"; readonly stage: "resolve"; readonly reason: string }
  | { readonly kind: "unresolved"; readonly reason?: string }
  | { readonly kind: "auth" | "timeout" | "unreachable" };

export type ExternalMcpProbeResult =
  | { readonly ok: true; readonly tools: ReturnType<typeof describeRemoteToolSurface> }
  | { readonly ok: false; readonly failure: ExternalMcpProbeFailure };

/** One resolved, probeable target: the trust-tier config `describeRemoteToolSurface` needs, and the
 *  hosted launch spec to connect with. */
type ProbeTarget = ResolvedFederatedConnection;

/** Either a usable target or the typed reason not to connect at all. A union rather than a throw:
 *  every branch (unknown id, wrong transport, disabled row, stale authorization) is an ordinary outcome. */
type ProbeTargetResolution = { readonly ok: true; readonly target: ProbeTarget } | { readonly ok: false; readonly failure: ExternalMcpProbeFailure };

/** Refuses an unsupported local-command row, a disabled row, and a row already parked `needs_reauth`, all from the
 *  record alone — before any credential is ever resolved.
 *  @returns The refusal, or `null` to continue resolving.
 *  @complexity O(1). */
function refuseBeforeResolving({ record, allowStdio }: { record: ExternalMcpServerRecord; allowStdio: boolean }, _optional = {}): ExternalMcpProbeFailure | null {
  // Only hosts that can run local commands may resolve their credentials for probing.
  if (record.transport === "stdio" && !allowStdio) return { kind: "local_command", stage: "record" };
  if (!record.enabled) return { kind: "disabled" };
  if (resolveExternalMcpAuthMode(record) === "oauth" && resolveExternalMcpOAuthStatus(record) === "needs_reauth") {
    return { kind: "reauth_required", stage: "stored", label: record.label };
  }
  return null;
}

/** Turns one store-read MISS into a typed failure. A row whose stored status was `"connected"` but whose
 *  live token refresh failed with an invalid grant during this exact call carries the typed
 *  `reauth_required` category; branching on the type (never the prose) keeps that distinction stable.
 *  @complexity O(1). */
function resolutionFailure({ failure }: { failure: ExternalMcpConfigFailure | undefined }, _optional = {}): ExternalMcpProbeFailure {
  if (failure?.category === "reauth_required") return { kind: "reauth_required", stage: "resolve", reason: failure.reason };
  return failure === undefined ? { kind: "unresolved" } : { kind: "unresolved", reason: failure.reason };
}

/** Resolves one `serverId` into a probeable target through the same store read a real connect uses,
 *  never a second, parallel reading of the row.
 *  @complexity O(n) in the workspace's configured server count (bounded by the store's per-workspace cap). */
async function resolveProbeTarget(
  { ports, record }: { ports: ExternalMcpProbePorts; record: ExternalMcpServerRecord },
  _optional = {},
): Promise<ProbeTargetResolution> {
  const { workspaceId, serverId } = record;
  const earlyRefusal = refuseBeforeResolving({ record, allowStdio: ports.connectStdio !== undefined });
  if (earlyRefusal) return { ok: false, failure: earlyRefusal };

  const { configs, failures } = await ports.readEnabledConfigs({ workspaceId });
  const config = configs.find((candidate) => candidate.serverId === serverId);
  if (!config) return { ok: false, failure: resolutionFailure({ failure: failures.find((candidate) => candidate.serverId === serverId) }) };

  const [resolved] = toResolvedFederatedConnections({ configs: [config] });
  // The record and resolved config can differ after a concurrent edit. Never switch transports mid-probe.
  if (!resolved || ("url" in resolved.launch) === (record.transport === "stdio")) {
    return { ok: false, failure: { kind: "local_command", stage: "launch" } };
  }
  return { ok: true, target: resolved };
}

/** Recognizes the probe's supported opaque HTTP and typed MCP authentication failures. */
function isProbeAuthFailure({ error }: { error: unknown }, _options = {}): boolean {
  const status = error && typeof error === 'object' ? (error as { status?: unknown; statusCode?: unknown }).status ?? (error as { statusCode?: unknown }).statusCode : undefined;
  if (status === 401 || status === 403 || error instanceof McpAuthFailedError) return true;
  return error instanceof McpProtocolError && /with HTTP (401|403)$/.test(error.message);
}

/** Only real Error instances and recognized protocol messages count as timeouts. */
function isProbeTimeoutFailure({ error }: { error: unknown }, _options = {}): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return true;
  if (!(error instanceof McpProtocolError)) return false;
  return error.code === 'MCP_TOOLS_LIST_TIMEOUT' || /request (?:timed out|was aborted)/.test(error.message);
}

function stdioFailure({ error, env }: { error: unknown; env: Readonly<Record<string, string>> }): ExternalMcpProbeFailure {
  const text = error instanceof Error ? error.message : String(error);
  const reason = redactSecrets({ input: text }, { exactSecrets: Object.values(env) }).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 2_000);
  return { kind: "stdio_failure", reason, timeout: isProbeTimeoutFailure({ error }) };
}

/** Connects once, lists, describes, and closes — the `finally` is the whole safety story for the
 *  outbound session, kept separate to stay under the complexity ceiling.
 *  @complexity O(t) in the remote's advertised tool count, plus one round trip. */
async function runProbe({ ports, target }: { ports: ExternalMcpProbePorts; target: ProbeTarget }, _optional: Record<string, never> = {}): Promise<ExternalMcpProbeResult> {
  let session: McpSessionPort | undefined;
  try {
    const requestTimeoutMs = target.config.connectTimeoutMs;
    // HTTP keeps its host-owned credential and error policy. Local launches use the opted-in connector.
    session = "url" in target.launch
      ? await ports.connect({ spec: target.launch, requestTimeoutMs })
      : await ports.connectStdio!({ connection: target });
    const tools = await listToolsWithin({ session, timeoutMs: requestTimeoutMs });
    return { ok: true, tools: describeRemoteToolSurface({ tools, config: target.config }) };
  } catch (err) {
    // Local launch/protocol diagnostics are actionable after removing the configured env values.
    if (!("url" in target.launch)) return { ok: false, failure: stdioFailure({ error: err, env: target.launch.env }) };
    // Report the failed connection without logging upstream errors that may contain credentials.
    // Upstream bodies/errors may contain credentials; only the closed category crosses this boundary.
    const auth = isProbeAuthFailure({ error: err });
    const timeout = isProbeTimeoutFailure({ error: err });
    const fallbackKind = timeout ? 'timeout' : 'unreachable';
    return { ok: false, failure: { kind: auth ? 'auth' : fallbackKind } };
  } finally {
    // The probe result is already decided; closing its optional session is best effort.
    await session?.close({}).catch(() => undefined);
  }
}

/** Resolves credentials, probes once, then closes. OAuth resolution can refresh and persist a grant, so
 *  this operation is not read-only.
 *  @complexity O(n + t) time and space for saved servers and advertised tools, plus bounded I/O. */
export async function probeExternalMcpServer(
  { ports, workspaceId, serverId }: { readonly ports: ExternalMcpProbePorts; readonly workspaceId: UUID; readonly serverId: string },
  _optional: Record<string, never> = {},
): Promise<ExternalMcpProbeResult> {
  const record = await ports.repo.findByServerId({ workspaceId, serverId });
  if (!record) return { ok: false, failure: { kind: "unknown_server" } };
  // A host verification port takes saved local commands first (approval, revision check, access-review cache).
  // Otherwise only a host stdio session factory lets the shared path launch them; without one it refuses them.
  if (record.transport === "stdio" && ports.stdio) return verifySavedStdio({ record, ports, stdio: ports.stdio });
  const resolution = await resolveProbeTarget({ ports, record });
  if (!resolution.ok) return resolution;
  return runProbe({ ports, target: resolution.target });
}
