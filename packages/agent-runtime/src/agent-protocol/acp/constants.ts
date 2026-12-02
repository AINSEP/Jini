/** @module agent-protocol/acp/constants
 * Protocol version, timeout defaults, artifact-detection patterns, and
 * model-config identifier sets used across all acp/ files. No dependencies
 * on other agent-protocol modules — safe to import from anywhere in acp/.
 */

/** ACP JSON-RPC protocol version sent in every `initialize` handshake. */
export const ACP_PROTOCOL_VERSION = 1;
export function unsupportedAcpProtocolVersionMessage({ protocolVersion }: { protocolVersion: unknown }): string | undefined {
  if (protocolVersion === undefined || protocolVersion === ACP_PROTOCOL_VERSION) return undefined;
  return `This agent did not negotiate ACP protocol version ${ACP_PROTOCOL_VERSION}.`;
}
/** ACP's auth_required error code */
export const ACP_AUTH_REQUIRED_ERROR_CODE = -32000;
/** Default timeout in milliseconds for short-lived ACP operations such as model detection. */
export const DEFAULT_TIMEOUT_MS = 15_000;
/** Absolute upper ceiling for any ACP-derived timeout value (24 hours). */
export const MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000;
// Gap-between-chunks watchdog for an ACP session stage. The timer resets on
// every line received from the agent, so this bounds *silent* periods, not
// total runtime. Default kept in line with a typical outer run-level
// inactivity watchdog (10 min) so agents that spend several minutes silently
// writing large artifacts do not get killed before that outer watchdog can
// apply. Callers can override via `stageTimeoutMs`; a host application may
// resolve its own branded environment variable to a value it passes in here
// (this package does not read any env var directly for this default).
// A non-positive `stageTimeoutMs` (`<= 0`) disables the watchdog entirely,
// mirroring a typical outer run-level watchdog's escape-hatch semantics —
// without this, a caller passing `stageTimeoutMs: 0` would call
// `setTimeout(..., 0)` and fail every ACP session on the next tick instead of
// disabling the watchdog.
/** Default per-stage inactivity watchdog timeout (10 minutes) for an ACP session; resets on every received line from the agent subprocess. */
export const DEFAULT_STAGE_TIMEOUT_MS = 10 * 60 * 1000;
/** Regex source fragment matching an opening DSML artifact or plain `artifact` tag in an ACP agent's text output. */
export const ACP_ARTIFACT_OPEN_PATTERN = String.raw`<\s*(?:\|?\s*DSML[\s,]+artifact\b|artifact\b)`;
/** Regex source fragment matching agent preamble text like "here is the generated file:" that precedes an artifact open tag. */
export const ACP_GENERATED_FILE_PREFIX_PATTERN =
  String.raw`(?:here\s+is|here'?s)\s+the\s+generated\s+file\s*:?\s*(?:\r?\n|\s)*`;
/** Compiled regex that detects the start of an ACP artifact echo in an `agent_message_chunk` delta; used to arm the DSML text suppressor. */
export const ACP_ARTIFACT_ECHO_START_RE = new RegExp(
  String.raw`^\s*(?:${ACP_ARTIFACT_OPEN_PATTERN}|${ACP_GENERATED_FILE_PREFIX_PATTERN}${ACP_ARTIFACT_OPEN_PATTERN})`,
  'i',
);
/** Shared cap for incremental artifact and tool-call suppression diagnostics. */
export const ACP_RAW_EVENT_SHAPE_DIAGNOSTIC_LIMIT = 8;
/** Normalised token IDs that identify a model-selection config option in an ACP `session/new` response's `configOptions` array. */
export const MODEL_CONFIG_OPTION_IDS: ReadonlySet<string> = new Set(['model', 'models', 'modelid', 'modelids']);

/** Session and metadata handshakes differ only in their fixed client name. */
export function acpInitializeParams({ clientName }: { clientName: string }, { clientVersion = 'runtime-adapter' }: { clientVersion?: string } = {}) {
  return { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: { terminal: false },
    clientInfo: { name: clientName, version: clientVersion } };
}

/** Internal errors for an unrelated request are bridge cleanup noise. */
export function isUnexpectedAcpInternalError({ code, id, expectedId }: {
  code: unknown; id: unknown; expectedId: unknown;
}): boolean {
  return code === -32603 && id !== expectedId;
}

export const AMR_STDERR_RETRY_TAIL_LIMIT = 16_000;
