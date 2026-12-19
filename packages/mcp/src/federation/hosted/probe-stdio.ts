import type { ExternalMcpServerRecord } from "@jini-ai/core/contracts/hosted-mcp";
import type { McpSessionPort, McpStdioLaunchSpec } from "../ports.js";
import { FEDERATED_CONNECTION_DEFAULTS } from "../config.js";
import { describeRemoteToolSurface } from "../trust.js";
import { REMOTE_TOOL_NAME_PATTERN } from "../remote-tool-name.js";
import { externalMcpAdmissionRevision } from "./access.js";
import type { ExternalMcpProbePorts, ExternalMcpProbeResult } from "./probe.js";
import { toResolvedFederatedConnections, type resolveSavedStdioConfig } from "./store-config.js";

export interface ExternalMcpStdioVerification {
  /** Approve this exact saved command and arguments for this request before resolving credentials. */
  approve(required: { record: ExternalMcpServerRecord; signal: AbortSignal }): Promise<boolean>;
  /** Bind the hosted store's resolveSavedStdioConfig to its credential and vault ports. */
  resolve(required: { record: ExternalMcpServerRecord; signal: AbortSignal }): ReturnType<typeof resolveSavedStdioConfig>;
  /** Use the host's stdio launcher. Abort must stop a pending spawn or handshake. */
  connect(required: { spec: McpStdioLaunchSpec; requestTimeoutMs: number; signal: AbortSignal }): Promise<McpSessionPort>;
  /** Publish to the same workspace-scoped cache read by the external MCP access review. */
  remember(required: { workspaceId: string; serverId: string; admissionRevision: string; names: readonly string[] }): void;
}

const MAX_STDIO_PROBE_TOOLS = 4096;
const TIMEOUT = { ok: false, failure: { kind: "timeout" } } as const;
const LOCAL_COMMAND = { ok: false, failure: { kind: "local_command", stage: "record" } } as const;
const UNRESOLVED = { ok: false, failure: { kind: "unresolved" } } as const;

async function listSavedStdio(
  { record, stdio, signal, timeoutMs }: {
    record: ExternalMcpServerRecord; stdio: ExternalMcpStdioVerification; signal: AbortSignal; timeoutMs: number;
  },
) {
  // The row can contain credentials and launch a process, so approval precedes resolution.
  if (!await stdio.approve({ record, signal })) return LOCAL_COMMAND;
  signal.throwIfAborted();
  const revision = externalMcpAdmissionRevision(record);
  const resolved = await stdio.resolve({ record, signal });
  // Only a usable saved config can become a launch spec.
  if (!resolved.ok) return UNRESOLVED;
  const [connection] = toResolvedFederatedConnections({ configs: [resolved.config] });
  // Only a resolution of the approved saved command may reach the local launcher.
  if (!connection || "url" in connection.launch || resolved.config.admissionRevision !== revision) return UNRESOLVED;
  signal.throwIfAborted();
  const session = await stdio.connect({ spec: connection.launch, requestTimeoutMs: timeoutMs, signal });
  return { ok: true as const, session, config: connection.config, revision };
}

async function verifiedListing(
  { record, repo, stdio, signal, timeoutMs }: {
    record: ExternalMcpServerRecord; repo: ExternalMcpProbePorts["repo"];
    stdio: ExternalMcpStdioVerification; signal: AbortSignal; timeoutMs: number;
  },
): Promise<ExternalMcpProbeResult> {
  const connected = await listSavedStdio({ record, stdio, signal, timeoutMs });
  if (!connected.ok) return connected;
  const { session, config, revision } = connected;
  let closed = false;
  const close = () => {
    // Both timeout and normal completion can reach cleanup, but close the child only once.
    if (closed) return;
    closed = true;
    void session.close({}).catch(() => undefined);
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    // A launcher resolving after its deadline still reaches the finally block and closes.
    signal.throwIfAborted();
    const listed = await session.listTools();
    // Bound the verification response and cache even if a child advertises a very large catalog.
    if (listed.length > MAX_STDIO_PROBE_TOOLS) return UNRESOLVED;
    const { workspaceId, serverId } = record;
    const current = await repo.findByServerId({ workspaceId, serverId });
    signal.throwIfAborted();
    // A changed or removed row must not publish a listing as the current enablement basis.
    if (!current || current.version !== record.version || externalMcpAdmissionRevision(current) !== revision) return UNRESOLVED;
    const tools = describeRemoteToolSurface({ tools: listed, config });
    const names = [...new Set(tools.map(tool => tool.remoteName).filter(name => REMOTE_TOOL_NAME_PATTERN.test(name)))];
    stdio.remember({ workspaceId, serverId, admissionRevision: revision, names });
    return { ok: true, tools };
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
}

export async function verifySavedStdio(
  { record, ports, stdio }: { record: ExternalMcpServerRecord; ports: ExternalMcpProbePorts; stdio: ExternalMcpStdioVerification },
): Promise<ExternalMcpProbeResult> {
  const controller = new AbortController();
  const timeoutMs = FEDERATED_CONNECTION_DEFAULTS.connectTimeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<ExternalMcpProbeResult>(resolve => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(TIMEOUT);
    }, timeoutMs);
  });
  const work = verifiedListing({ record, repo: ports.repo, stdio, signal: controller.signal, timeoutMs });
  try {
    return await Promise.race([work, deadline]);
  } catch {
    // Launcher and child errors can expose command arguments or environment values.
    return controller.signal.aborted ? TIMEOUT : { ok: false, failure: { kind: "unreachable" } };
  } finally {
    clearTimeout(timer);
  }
}
