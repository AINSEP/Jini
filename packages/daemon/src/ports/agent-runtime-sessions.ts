/** @file Session types daemon passes to the host-bound ACP/PI attach functions; restated (single consumer, DESIGN B4). Node-typed transport, so not core. */
import type { ChildProcess } from 'node:child_process';
import type { AcpToolFrameReading, RuntimeBuildOptions } from '@jini-ai/core/contracts/agents';

/** A JSON-RPC 2.0 request or response identifier. May be a numeric integer or a string. */
type JsonRpcId = string | number;

/** An arbitrary JSON object with string keys and unknown values. Used as a loose type for parsed RPC frames. */
/** ACP records may contain unvalidated provider values; this does not assert JSON safety. */
type UnknownRecord = Record<string, unknown>;

/**
 * Loose descriptor for a single MCP server entry as supplied by a caller.
 * All fields are typed `unknown` so the builder can safely normalise them
 * without trusting the caller's type discipline.
 */
export interface AcpMcpServerInput {
  type?: unknown;
  name?: unknown;
  command?: unknown;
  args?: unknown;
  env?: unknown;
}

/** One option offered by an ACP agent for a pending tool permission request. */
interface AcpPermissionOption {
  readonly optionId: string;
  readonly kind?: string;
  readonly name?: string;
  readonly [key: string]: unknown;
}

/**
 * The complete, host-auditable context for an ACP agent's request to perform
 * one of *its own* tool calls. Selecting an option authorizes or rejects the
 * agent's native tool execution; it is intentionally distinct from Jini's
 * `ToolExecutor`, which only executes Jini-registered delegated tools.
 */
export interface AcpPermissionRequest {
  readonly requestId: JsonRpcId;
  readonly sessionId: string | null;
  readonly toolCall: UnknownRecord | null;
  readonly options: readonly AcpPermissionOption[];
  /** Original ACP request parameters for forward-compatible audit storage. */
  readonly rawParams: UnknownRecord;
  /** The call's arguments as the request or an earlier tool-call update gave them. Some agents send
   * none with the request itself. Absent when none were seen. */
  readonly toolInput?: unknown;
  /** Aborts when the request is abandoned: the turn was cancelled or ended. */
  readonly signal?: AbortSignal;
}

/** A host's response to an {@link AcpPermissionRequest}. */
export type AcpPermissionDecision =
  | { readonly outcome: 'selected'; readonly optionId: string }
  | { readonly outcome: 'cancelled' };

/**
 * Injected ACP authorization seam. It may be async so a host can persist an
 * audit record or await an interactive policy decision before replying.
 */
export type AcpPermissionHandler = (
  request: AcpPermissionRequest,
) => AcpPermissionDecision | Promise<AcpPermissionDecision>;

/** Public state/abort handle returned by {@link attachAcpSession}. */
export interface AcpSessionController {
  getDurableSessionId(): string | null;
  completedSuccessfully(): boolean;
  detach?(): void;
  abort(): void;
}

/**
 * Options for `attachAcpSession`. All fields except `child`, `prompt`, and
 * `send` are optional and carry sensible defaults.
 */
export interface AttachAcpSessionOptions {
  live?: {
    state: {
      resume?: { sessionId: string | null; durableSessionId: string | null; nextId: number; activeModel: string | null };
    };
    onTurnEnd(sessionId: string | null): void;
  };
  /** Host-authorized parity: bypass native permission requests; disable silence watchdog. */
  cliParity?: boolean;
  child: ChildProcess;
  prompt: string;
  cwd?: string;
  model?: string | null;
  effort?: string;
  imagePaths?: string[];
  mcpServers?: AcpMcpServerInput[];
  // Passed through to buildAcpSessionNewParams — see AcpSessionOptions.
  envFormat?: 'array' | 'map';
  send: (requiredArgs: { event: string; payload: unknown }) => void;
  /**
   * Receives every native ACP tool-permission request before the agent can
   * execute it. Omit it to answer by `permissionMode`; a handler that throws
   * or picks an unoffered option cancels the request instead of failing the run.
   */
  onPermissionRequest?: AcpPermissionHandler;
  /** Looked at first: answers a request about one of the person's own tools, or returns undefined
   * to leave it to `onPermissionRequest` or the default policy. A throw or rejection cancels. */
  personalToolPermission?: (request: AcpPermissionRequest) => Promise<AcpPermissionDecision> | undefined;
  /** Default policy when no handler is injected: bypass allows once; otherwise reject. */
  permissionMode?: RuntimeBuildOptions['permissionMode'];
  /** Every permission request is refused, no handler is asked, and the refusal is shown in the chat.
   * For one-shot runs that keep a non-interactive CLI's own rules. */
  refusePermissions?: boolean;
  /** Passed to the session: the definition's reading of the CLI's own tool frames. */
  readToolFrame?: (frame: Readonly<Record<string, unknown>>) => AcpToolFrameReading | undefined;
  stageTimeoutMs?: number;
  /** Saved handle to restore if the agent advertises resume or load. */
  resumeSessionId?: string | null;
  /** Full transcript prompt, including the current turn, for an unsupported restore. */
  coldStartContext?: string;
  /** Optional host deduplication across subprocesses for the same durable session. */
  shouldWarnUnsupportedModel?: (sessionId: string) => boolean;
  /** Reports whether a tool server was admitted after a successful handshake. Returns true for a new refusal. */
  shouldWarnMcpServer?: (sessionId: string, name: string, unavailable: boolean) => boolean;
  /** Awaited before stdin is closed or the child is signalled, so the caller can record the child's descendants while it is alive. A rejection is ignored. */
  beforeRelease?: () => Promise<void>;
}

/** A plain JSON object — the base payload type for pi RPC messages. */
type JsonRecord = Record<string, unknown>;
/** Callback signature for forwarding a typed event to the daemon's SSE layer. */
type SendAgentEvent = (requiredArgs: { event: string; payload: JsonRecord }) => void;

/** Options for `attachPiRpcSession`. All fields map directly to the pi RPC protocol. */
export type PiRpcSessionOptions = {
  child: ChildProcess;
  prompt: string;
  model?: string | null;
  send: SendAgentEvent;
  imagePaths?: string[];
  uploadRoot?: string;
  /** Explicit post-completion grace period before SIGTERM. Native hosts resolve env defaults. */
  gracefulShutdownMs?: number;
  live?: { nextRequestId(): number; onTurnEnd(): void };
};
/** Handle returned by `attachPiRpcSession` for querying run state and requesting abort. */
export type PiRpcSession = {
  hasFatalError(): boolean;
  abort(): void;
  detach?(): void;
};

export type AcpAttachRequired = Pick<AttachAcpSessionOptions, 'child' | 'prompt' | 'send'>;
export type AcpAttachOptional = Omit<AttachAcpSessionOptions, 'child' | 'prompt' | 'send'>;
export type PiRpcAttachRequired = Pick<PiRpcSessionOptions, 'child' | 'prompt' | 'send'>;
export type PiRpcAttachOptional = Omit<PiRpcSessionOptions, 'child' | 'prompt' | 'send'>;
