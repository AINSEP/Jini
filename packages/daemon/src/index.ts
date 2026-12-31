/**
 * @module @jini-ai/daemon
 *
 * Stateful kernel orchestration: RunLifecycle, the durable EventLog port,
 * ToolExecutor and the AgentExecutor runtime driver. Feature storage is injected;
 * ArtifactStore belongs to @jini-ai/artifacts. Routines own scheduling and their
 * CRUD/run-history port. Terminal sessions own PTY lifecycle, session access and
 * kill/write/resize locking. Startup data migration belongs here because it must
 * precede service startup, rather than run inside the pure core interfaces.
 *
 * Run contracts:
 * - cancel records intent; drivers finish after the real outcome is known.
 *   RunLifecycle does not spawn or signal processes because those mechanics
 *   belong to the runtime driver. Late cancellation listeners receive the last
 *   request immediately so asynchronous driver setup cannot miss cancellation.
 * - resume reuses the same runId and EventLog cursor sequence without a new start
 *   event. This is distinct from resuming a vendor CLI session. The lifecycle's
 *   run registry is internal, not a separate RunStore token; durable event replay
 *   must not be confused with persistence of arbitrary live process state.
 * - start/finish own start/end events; DriverEmittableInput is an explicit union
 *   so drivers cannot originate those transitions. Unknown or terminal emits
 *   throw because they indicate driver bugs. The cancelled/canceled spelling
 *   bridge preserves the protocol's existing state and payload vocabularies.
 * - Pending durable starts are awaited before exposing run records or parking
 *   terminal waiters: a failed append must not expose an uncommitted run.
 *
 * Tool security and confirmation:
 * - Tool policy authorization and user confirmation are separate gates.
 *   A transport delegate may veto an allowed policy decision, never override a
 *   denial. ToolExecutor is the invocation boundary; handlers are not exposed.
 * - A synchronous undefined confirmation parks the promise for
 *   resumeConfirmation; an async promise resolving to undefined is a denial.
 *   Audit records and pending confirmations are process-local, so cross-restart
 *   durability needs a host-owned store. Unknown tool IDs throw as routing bugs;
 *   denial, timeout, cancellation and handler failure are result variants.
 * - maxOutputBytes bounds UTF-8 string output; structured output is not a general
 *   serialization limit. Handler timeout/controller cleanup occurs at settlement
 *   points; it must not leave an active execution behind.
 *
 * Runtime driver invariants:
 * - Parsed event delivery uses a per-run FIFO and drains before finish so end is
 *   durably last. A failed emit does not block later queued events. Cancellation
 *   stops the full descendant process tree because tools may spawn grandchildren.
 * - Native ACP permission requests fail closed without an injected policy.
 *   Autonomous CLI tool-use telemetry is observational; delegated Jini calls go
 *   through ToolExecutor with authorization, confirmation and audit intact.
 * - Vendor usage is narrowed to protocol fields, rather than inventing wire
 *   fields; error payloads stay minimal. Session handles and turn-end control
 *   are runtime/continuation concerns, distinct from RunLifecycle.resume.
 * - Failure classification belongs to run/core/retry. Signal kills may be
 *   transient (including OOM/eviction); the conservative side-effect guards and
 *   one-retry limit bound duplicate work and wasted attempts. Resumability
 *   metadata does not itself start an automatic retry loop.
 * - Runtime behavior follows def-declared fields, not agent-ID branches, so a
 *   second CLI with the same prompt/output/lock behavior needs no driver fork.
 * - MCP mechanisms have one strategy dispatcher. Per-CLI identity and argv stay
 *   in runtime defs; mechanism staging, server merging and env serialization
 *   stay shared. Existing user servers are merged rather than clobbered.
 * - MCP config files are run-scoped because concurrent runs cannot share bearer
 *   identity. The project's .mcp.json is only a merge source; staged files are
 *   removed at cleanup so live credentials do not outlast the run. Credentials
 *   travel in environments, never argv, which other local users can inspect.
 * - until-close stdout and incomplete sanitized lines are bounded because an adversarial child can exhaust the
 *   daemon heap. Whole chunks preserve multibyte characters; a host truncation
 *   note follows vendor sanitization so redaction cannot hide missing output.
 * - Fallible buildArgs, staged-file cleanup, classification and reporting must
 *   not strand runs or runtime locks; post-close failures cannot prevent finish.
 * - Frontend session bindings use attachment identity because reconnects reuse
 *   session IDs; stale detach handles must not remove replacement sessions.
 *   Run-start adapters forward imagePaths, extraAllowedDirs and uploadRoot.
 * - Remote/delegated tool events do not establish retry idempotency. A durable
 *   solution belongs at the lifecycle or transport boundary, rather than a
 *   restart-unsafe recorder cache that makes the two paths disagree.
 *
 * The opt-in @jini-ai/server/adapters/node-pty adapter uses node-pty's native addon (it moved out of
 * this package: daemon imports no Node PTY library). Linux hosts selecting it need python3, make and
 * a C/C++ compiler for fallback compilation.
 * Vendoring foreign prebuilt binaries would create an unowned maintenance burden.
 * See the owning modules and packages/daemon/README.md for detailed contracts.
 */
export * from './event-log.js';
export * from './close-status.js';
export * from './idle-monitor.js';
export * from './run-lifecycle.js';
export type { ExactSecretsReader } from './run-exact-secrets.js';
export { formatRunLogLine } from './run-log-lines.js';
export { createDaemonRunServices, type DaemonRunServices } from './run-services.js';
export {
  DEFAULT_TERMINAL_RETENTION_MS,
  DEFAULT_MAX_TERMINAL_RUNS,
  DEFAULT_SLOW_RUN_THRESHOLD_MS,
  resolveIdempotentReplayRunId,
  registerIdempotencyKeyIfPresent,
  clearIdempotencyIndexEntryIfMatching,
} from './run-lifecycle-registry.js';
export { buildStartPayload } from './run-lifecycle-registration.js';
export { deliverReplayedEvents, deliverUndeliveredEvents, finishStreamSubscription } from './run-lifecycle-events.js';
export {
  DEFAULT_TOOL_RESULT_MEDIA_MAX_BYTES,
  DEFAULT_TOOL_RESULT_MEDIA_MIN_BASE64_CHARS,
  DEFAULT_TOOL_RESULT_MEDIA_PUT_TIMEOUT_MS,
  defaultToolResultMediaUrl,
  offloadToolResultMedia,
  toolResultMediaKey,
  toolResultMediaType,
  type ToolResultMediaStoreOptions,
} from './tool-result-media-offload.js';
export { computeRetentionDelayMs, armWatchdogIfConfigured, armSlowRunWatchdogIfConfigured } from './run-lifecycle-timers.js';
export type { RunWatchdogOptions, RunWatchdogExpiry } from './run-watchdog.js';
export * from './ai-trace-lifecycle.js';
export { type ConfirmationDecision, type ToolAuthorizationRequest, type ToolConfirmationRequest, type ExecutionDelegate, type ToolExecutionPhase, type ToolExecutionAuditEvent, type ToolExecutionAuditRecord, type ToolExecutionStatus, type ToolExecutionErrorKind, type ToolExecutionResult, type ToolExecutor, type PrepareToolGuidance, type CreateToolExecutorOptions } from './tool-executor-types.js';
export { DEFAULT_MAX_AUDIT_RECORDS } from './tool-executor-audit.js';
export { createCommandLifecycle, type CommandLifecycleOptions } from './command-lifecycle.js';
export { createToolExecutor } from './tool-executor.js';
export * from './delegated-tool-bridge.js';
export { createDelegatedOperationHandler, type DelegatedOperationDispatcher, type DelegatedOperationOutcome } from './delegated-operation.js';
export type { DelegatedOperationReceipt } from '@jini-ai/protocol';
// Hosts that watch daemon runs need the protocol's terminal-state rule without a second import.
export { isTerminalRunState } from '@jini-ai/protocol';
export * from './remote-tool-bridge.js';
export * from './remote-tool-executor.js';
export * from './routing-tool-executor.js';
export * from './frontend-session-registry.js';
export * from './frontend-capability-tools.js';
export * from './page-approval-context.js';
export * from './agent-executor/index.js';
export { createSiteFolderGrants, type SiteFolderGrantHost } from './site-folder-grants.js';
export { chatPeerIdentity } from './agent-executor/live-chat/identity.js';
export * from '@jini-ai/core/contracts/agents/legacy-warm-chat';
export { createLiveChatPool, liveChatPoolFullDetail, DEFAULT_LIVE_CHAT_LIMIT, type LiveChatPool, type LiveChatSlot } from './agent-executor/live-chat/pool.js';
export { LiveChatLaunchError, type LiveChatErrorCode } from './agent-executor/live-chat/errors.js';
export { DEFAULT_LIVE_CHAT_IDLE_MS, DEFAULT_DORMANT_LEASE_MS, DEFAULT_PEER_POLL_MS, toLegacyWarmPeerRecord, type LiveChatsOptions } from './agent-executor/live-chat/options.js';
export type { PeerAddressState, PeerInboxMessage, PeerInboxPort, PeerTurnPlane, PeerTurnRecord, PeerTurnStore } from './agent-executor/live-chat/ports.js';
export { LIVE_CHAT_CRASH_LIMIT, LIVE_CHAT_CRASH_WINDOW_MS, type LiveChatRunInput } from './agent-executor/live-chat/registry.js';
export { resolveAlwaysOn, type AlwaysOnSetting, type AlwaysOnSource } from './agent-executor/live-chat/setting.js';
export { fencePeerMail, PEER_HOP_LIMIT } from './agent-executor/live-chat/peer-mail.js';
export type { LiveChatIdentity } from './agent-executor/live-chat/identity.js';
export * from './terminal-session.js';
export * from './tokens.js';
export * from './run/core/result.js';
export * from './run/core/failure-taxonomy.js';
export * from './run/core/retry.js';
export * from './run/diagnostics/diagnostics.js';
export * from './continuation/index.js';
export * from './routines/types.js';
export * from './routines/schedule.js';
export * from './routines/occurrences.js';
export * from './routines/cron.js';
export * from './routines/scheduler.js';
export * from './routines/handlers.js';
export * from './routines/feed-watch.js';
export * from './routines/spending.js';
export { createRoutineActionGate, type RoutineToolContentPolicies } from './routines/action-gate.js';
export * from './routines/routine-errors.js';
export { createInMemoryRoutineStore, summarizeLastRun, type RoutineCreateInput, type RoutineUpdateInput, type RoutineStore, type InMemoryRoutineStore } from './routines/routine-store.js';
export type { RoutineEraseRequest, RoutineEraseResult, RoutineEraseBlockers } from './routines/erase.js';
export * from './routines/commands.js';
export * from './routines/run-handler.js';
export * from './routines/tools.js';
export * from './routines/approval-event.js';
export * from './routines/approval-observer.js';
export * from './routines/host-lifecycle.js';
export * from './routines/wake-receiver.js';

export * from './attachment-content.js';

export type { StdoutJournalBlobPort } from './tool-result-diagnostics.js';
export { sliceWholeChars, sliceWholeTail } from './tool-result-diagnostics.js';
export * from './tool-access-lowering.js';

export * from './run-tool-consent.js';

export * from './legacy-data-migration.js';

export * from './delegated-result-correlation.js';
export { createCodeModeRegistration, type CodeModeOptions } from './code-mode.js';
