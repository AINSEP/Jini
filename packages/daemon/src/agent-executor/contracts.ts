import { legacyWarmOption, type LegacyWarmOptions } from '@jini-ai/core/contracts/agents/live-chat-session';
import type { AgentConfigHomeOptions } from '@jini-ai/core/contracts/agents';
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { Logger } from "@jini-ai/core/primitives";
import type { RunHomeSeams } from '../ports/agent-runtime.js';
import type { ClaudeExecutorOptions } from './claude/contracts.js';
import type { McpJsonServerEntry } from './mcp-json-file.js';
export type { PreparedClaudeConfigDir, ClaudeConfigDirSeams, ClaudeConfigDirIsolationOptions } from './claude/contracts.js';

import type { DelegatedResultCorrelation } from '../delegated-result-correlation.js';
import type { StdoutJournalBlobPort } from '../tool-result-diagnostics.js';
import type { MessageAttachmentImage } from '../attachment-content.js';
import type { McpBridgeProbe } from './mcp-bridge-probe.js';
import type { AgentExecutorRuntimePorts } from '../ports/runtime.js';
import type {
   ChildProcess,
} from 'node:child_process';
import type {
   Principal,
} from '@jini-ai/core';
import type {
   RunAgentPayload,
   RunErrorPayload,
   MessageRelayVia,
   RelayedUserMessage,
} from '@jini-ai/protocol';
import type { AgentRuntimePort } from '../ports/agent-runtime.js';
import type { AcpMcpServerInput, AcpPermissionHandler } from '../ports/agent-runtime-sessions.js';
import type { PromptAugmenter } from '@jini-ai/core/contracts/agents';
import type { ReplyLength } from '@jini-ai/core/contracts/agents/reply-length';
import type { ProcessSnapshot, StartupSpanSink, StopProcessesResult } from '@jini-ai/core/contracts/runtime';
import type {
   RunByteJournal,
} from '../continuation/journal.js';
import type {
   RunRetrySideEffectState,
} from '../run/core/retry.js';
import type {
   ToolExecutor,
} from "../tool-executor-types.js";
import type {
   RunLifecycle,
} from '../run-lifecycle.js';

/**
 * A parsed, loosely-typed event as produced by one of `@jini-ai/agent-runtime`'s
 * four stream-parser factories — each parser's `onEvent` callback receives
 * `Record<string, unknown>` with a `type` discriminant, not a typed union.
 */
export type StreamHandler = { feed(args: { chunk: string }): void; flush(): void };

export const SUPPORTED_STREAM_FORMATS = [
  'claude-stream-json',
  'json-event-stream',
  'qoder-stream-json',
  'acp-json-rpc',
  'pi-rpc',
  'plain',
] as const;

/** The families of the registry's stream-format this driver implements — see index.ts module doc. */
export type SupportedStreamFormat = (typeof SUPPORTED_STREAM_FORMATS)[number];

export type JsonStreamFormat = Exclude<SupportedStreamFormat, 'acp-json-rpc' | 'pi-rpc' | 'plain'>;

/**
 * `streamFormat` values `wireChildLifecycle` drives directly off raw
 * `child.stdout` `'data'` events: the 4 JSON-stream-parser formats (fed
 * through a real `feed()`/`flush()` state machine via
 * {@link createStreamHandlerForDef}) plus `'plain'` (no parser at all —
 * each chunk is forwarded verbatim as a `text_delta`, see that function's
 * doc). Distinct from `'acp-json-rpc'`/`'pi-rpc'`, which own their own
 * JSON-RPC prompt/event protocol and get their own
 * `wireAcpLifecycle`/`wirePiRpcLifecycle` wiring instead.
 */
export type ChildDrivenStreamFormat = JsonStreamFormat | 'plain';

/**
 * Whether `run()` can drive a given def, and — when it can — its `streamFormat` already narrowed for
 * the dispatch logic that follows. The narrowing rides along deliberately: it is what lets `run()`
 * delegate every compatibility guard here without then re-checking the format to satisfy the type
 * system, which would leave an unreachable branch behind.
 */
export type AgentExecutorCompatibility =
  | { readonly supported: true; readonly streamFormat: SupportedStreamFormat }
  | { readonly supported: false; readonly reason: string };

/**
 * Result of translating one parsed stream event into this engine's
 * vocabulary. `'agent'` is the common case (forward as a `RunAgentPayload`
 * via the `'agent'` run event); `'error'`, `'turn-end'` and `'run-end'` are the
 * type values `run()` handles specially rather than passing through (see
 * index.ts module doc); `'ignored'` covers anything the 4 parsers never actually
 * produce plus defensively malformed/non-record input.
 *
 * `'agent'`'s optional `sessionId` (gap 5, session resume — see
 * `RunEndPayload.sessionRef`'s doc in `@jini-ai/protocol`) remains a daemon-internal
 * side channel for lifecycle wiring to capture the locator and thread it into
 * its terminal `finish()` call. The `'status'` wire payload also carries
 * `sessionId` so durable hosts can persist it immediately, before a process
 * crash can prevent the terminal `end` event from arriving. Runtime stream parsers normalize
 * the provider's session or thread identifier into this shared locator.
 *
 * `'turn-end'`'s optional `stopReason` (gap 3, capability-routed
 * continuation transport) is the same kind of internal side channel: the
 * stream parser emits `stopReason` after every
 * `tool_use` block in the same assistant message has already been
 * translated (so a caller can decide whether to keep stdin open before
 * closing it), but v1 (pre-gap-3) discarded it and closed stdin
 * unconditionally on any `turn-end` — see `070311a07^:packages/daemon/source-map.md`'s
 * "Design decision 2" note. `wireChildLifecycle` now reads it to decide
 * whether `stop_reason: 'tool_use'` means "inject a tool result and keep
 * going" (gap 3, gated — see `ContinuationOptions`) or "close stdin as
 * before" (the unconditional default when no continuation is configured).
 */
export type AgentRuntimeEventTranslation =
  | { readonly kind: 'agent'; readonly payload: RunAgentPayload; readonly sessionId?: string }
  | { readonly kind: 'error'; readonly payload: RunErrorPayload }
  | { readonly kind: 'turn-end'; readonly stopReason?: string }
  /**
   * The parser's own terminal `end` event, mirroring the direct-provider loops' `{type:'end',
   * reason}`. `reason` is a terminal vocabulary the daemon forwards verbatim onto the run's end
   * payload (`max_tool_turns` today) rather than interpreting.
   */
  | { readonly kind: 'run-end'; readonly reason?: string }
  | { readonly kind: 'ignored' };

/** Machine-readable failure reasons `run()` can reject with — every one is preceded by a `lifecycle.finish({status:'failed'})` call (see index.ts module doc's Invariant section). */
export type AgentExecutorErrorCode =
  | 'FILESYSTEM_POLICY_UNSUPPORTED'
  | 'FILESYSTEM_POLICY_INVALID'
  | 'NATIVE_TOOL_POLICY_UNSUPPORTED'
  /** The run needs consent for the tools in `details.keys`; a host can ask and start again. */
  | 'NATIVE_TOOL_APPROVAL_REQUIRED'
  | 'AGENT_MODEL_UNRESOLVED'
  | 'AGENT_PERMISSION_MODE_INVALID'
  | 'EXTERNAL_DRIVER_DISABLED'
  | 'AGENT_NOT_FOUND'
  | 'AGENT_RUNTIME_UNSUPPORTED'
  | 'AGENT_BINARY_NOT_RESOLVED'
  | 'AGENT_SPAWN_FAILED'
  | 'AGENT_PROMPT_TOO_LARGE';

/** Thrown by `AgentExecutor.run()` on every failure path — never a bare `Error`, so callers can branch on `.code` instead of parsing `.message`. */
export class AgentExecutorError extends Error {
  readonly code: AgentExecutorErrorCode;
  readonly details?: AgentExecutorErrorDetails;
  requestId?: string | undefined;

  constructor({ code, message }: { readonly code: AgentExecutorErrorCode; readonly message: string }, { details, cause }: { readonly details?: AgentExecutorErrorDetails | undefined; readonly cause?: unknown } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'AgentExecutorError';
    this.code = code;
    if (details) this.details = details;
  }
}

/** Structured facts about a refusal, so a host need not read the message. */
export type AgentExecutorErrorDetails = { keys: string[] };

/** One host-drafted prompt an argv-bound run may carry instead of the base. */
export type ArgvPromptVariant = {
  readonly id: 'full' | 'catalog' | 'pointer' | 'base';
  readonly prompt: string;
};

/**
 * Host-drafted prompt alternatives for an argv-bound def that declares `argvPromptPosition: 'last'`.
 * The executor tries `full`, `catalog`, `pointer`, then the unmodified base against the real argv
 * and resolved binary, then reports the one it validated through `onSelected` before spawn. A
 * rejection from `onSelected` refuses the run before any process starts. Ignored for every other def.
 */
export type ArgvPromptVariants = {
  readonly candidates: readonly ArgvPromptVariant[];
  readonly onSelected: (
    required: { runId: string; id: ArgvPromptVariant['id'] },
    optional?: { signal?: AbortSignal },
  ) => Promise<void>;
};

export interface AgentExecutorRunInput extends AgentConfigHomeOptions {
  /**
   * Trusted host identity, never inferred from prompt text or CLI frames. `false` says this run is
   * not a live chat: it gets no identity (not even from `warmChat` or a session id), so it runs
   * one-shot, receives no peer mail and does not count as a principal. A host that gives its chats a
   * real principal id should pass `false` for its other runs.
   */
  readonly liveChat?: import('./live-chat/identity.js').LiveChatRunInput | false;
  /** @deprecated One-release alias of `liveChat`, with `siteName` as the label. */
  readonly warmChat?: { workspaceId: string; principalId: string; chatId: string; siteName: string };
  /** The run's scheduled grant. A call approved with the schedule runs without a second card. */
  readonly approvedSchedule?: Pick<import('@jini-ai/core').RunRef, 'scheduled' | 'actionGate'>;
  /**
   * This run's approval cards. A port given here is used in place of the executor's; an omitted one
   * keeps the executor's. Unattended runs use a separate turn and retain personal servers and
   * browser tools on adapters that can hold a call before execution. Calls that need a human
   * decision return a refusal without waiting on a card.
   */
  readonly approvals?: 'unattended' | Pick<CreateAgentExecutorOptions, 'personalToolApproval' | 'nativeDeleteApproval'>;
  /** Optional argv-fit alternatives; `prompt` stays the base (history, context, mandatory content). */
  readonly argvPromptVariants?: ArgvPromptVariants;
  /** Host-selected mandatory filesystem boundary; no user grant may widen it. */
  readonly filesystemRoot?: string;
  readonly runId: string;
  readonly agentId: string;
  readonly prompt: string;
  readonly cwd: string;
  /** Trusted host instructions for this run. Omission uses the prompt augmenter; an empty string disables that fallback. */
  readonly systemPromptOverlay?: string;
  /** Reply length for supported native runs with an explicit system prompt overlay. Defaults to Short. */
  readonly replyLength?: ReplyLength;
  /** Optional host-selected model id, forwarded to every runtime transport. */
  readonly model?: string;
  /** Authoritative starting model from the resumed OpenCode chat, when known. */
  readonly resumedModelId?: string;
  /** Set only when the recorded session model came from Default. */
  readonly resumedModelWasDefault?: boolean;
  /** Optional host-selected reasoning effort, forwarded to runtime argv builders. */
  readonly reasoning?: string;
  /**
   * Forwarded to `RuntimeBuildOptions.permissionMode`. Omitted means 'bypass', so the assistant
   * has all its tools: a spawned subprocess has no TTY to answer a CLI's own prompt, and app approval
   * cards use hooks and protocol requests that still ask under bypass. It is 'restricted' when
   * omitted only if built-in tools are off (`nativeToolAccess: false`, `disableNativeBuiltins`, or the
   * person's own preference). Pass 'restricted' to limit a run. An unknown mode is rejected before launch.
   */
  readonly permissionMode?: 'bypass' | 'restricted';
  /** Host-authorized native shell/edit grant; unsupported restricted providers fail before spawn. */
  readonly nativeToolAccess?: boolean;
  /** Independent host-verified permissions, snapshotted for this run. */
  readonly nativeCapabilities?: Partial<import('@jini-ai/core/contracts/agents').NativeCapabilities>;
  /** Approved parent plugin IDs and short instructions for native child startup. */
  readonly subagentStartContext?: { ids: readonly string[]; instructions: string };
  /**
   * Trusted-host CLI parity; never derived from prompt/context fields.
   *
   * Omitted means full CLI access for a bypass run with native tool access; `false` turns it off.
   * Passing `true` also keeps the CLI's own default model and tool loading; omission does not change
   * those.
   */
  readonly cliParity?: boolean;
  /**
   * Host-validated image files. How each one actually reaches the model
   * depends on `def.imageDelivery` (see `@jini-ai/agent-runtime`'s `types.ts`):
   * a `'native'` def forwards these through its own protocol (argv, ACP
   * `resource_link` blocks, or pi-rpc's base64 `images` field); a
   * `'prompt-path'` def (currently just `claude`) instead gets them named in
   * the prompt text and its allowed directories widened, via
   * `image-prompt-delivery.ts#applyImagePromptDelivery`, called once near
   * the top of `run()` in `launch.ts`.
   */
  readonly imagePaths?: readonly string[];
  /** Host-prepared pixels from the shared attachment reader, for structured message delivery. */
  readonly imageContents?: readonly MessageAttachmentImage[];
  /** Additional host-validated directories the runtime may read. */
  readonly extraAllowedDirs?: readonly string[];
  /** Owner-picked folders outside filesystemRoot: readable where the CLI can enforce read-only, never
   * a writable grant. Refused before spawn when unsafe (see `validateReadOnlyExtraDirs`). */
  readonly readOnlyExtraDirs?: readonly string[];
  /** Filesystem access level when `filesystemRoot` is set; omitted is the strict `'restricted'` default.
   * `'local-full'` is for owner-only local chats only (see `RuntimeBuildOptions.filesystemAccess`). */
  readonly filesystemAccess?: 'restricted' | 'local-full';
  /** Trusted root that must contain pi-rpc image paths after realpath resolution. */
  readonly uploadRoot?: string;
  /**
   * Credential(s) this run's selected agent/provider needs (e.g. `{ ANTHROPIC_API_KEY: '...' }`),
   * delegated explicitly by the host and merged into the baseline-allowlisted env below. Never
   * read implicitly from `process.env` — see SEC-001.
   */
  readonly credentialEnv?: Record<string, string>;
  /**
   * Explicit escape hatch: when supplied, used verbatim as the spawned subprocess's entire
   * environment (no allowlist filtering) — for tests and hosts that have already done their own
   * scoping. When omitted (the default), the subprocess gets only `BASELINE_AGENT_ENV_KEYS` from
   * the host's real env plus `credentialEnv`, never a full `process.env` passthrough. A spawned
   * coding-agent CLI is prompt-influenced and must be treated as potentially adversarial; it must
   * not inherit secrets the daemon process happens to hold for unrelated reasons. See SEC-001
   * (`ADS-memory/reports/proposals/PROP-agent-subprocess-env-allowlist-2026-07-21.md`) and locked
   * architecture decision C8 (`ADS-memory/reports/jini-port/extraction-plan.md`).
   */
  readonly env?: NodeJS.ProcessEnv;
  /**
   * Stored session id for this (conversation, agent) pair from a prior run's
   * `RunEndPayload.sessionRef` (see `@jini-ai/protocol`'s doc on that field) — set when the host
   * wants this run to continue that CLI session instead of starting cold. Forwarded verbatim into
   * `RuntimeContext.resumeSessionId`; a `resumesSessionViaCli` def (see
   * `@jini-ai/agent-runtime`'s `types.ts`) reads it to pass its CLI's own resume flag, in which case
   * the host should send only the latest user turn as `prompt`, not the full transcript. `null` and
   * omitted are equivalent: no resume target for this run.
   */
  readonly resumeSessionId?: string | null;
  /** Host-rendered full transcript (including the current turn) if ACP cannot restore the saved session. */
  readonly coldStartContext?: string;
  /**
   * A fresh id the host mints and persists when starting a session it wants resumable on a later
   * turn (i.e. no `resumeSessionId` is available yet). Forwarded verbatim into
   * `RuntimeContext.newSessionId`; a `resumesSessionViaCli` def passes it to its CLI's own
   * "start with this id" flag so a later turn's `resumeSessionId` can continue the same underlying
   * CLI session. Ignored by defs that don't declare `resumesSessionViaCli`.
   */
  readonly newSessionId?: string;
  /**
   * Forwarded verbatim to `RuntimeBuildOptions.disallowedTools` (see `@jini-ai/agent-runtime`'s
   * `types.ts`) — Finding 2 of SEC-assistant-env-isolation-2026-09-07. A mechanism only: this
   * package bakes in no opinion about which tools to name; the host decides. `undefined`/empty
   * means no restriction, byte-identical to today's behavior.
   */
  readonly disallowedTools?: readonly string[];
  /** Same mechanism as {@link disallowedTools}, forwarded to `RuntimeBuildOptions.allowedTools`. */
  readonly allowedTools?: readonly string[];
  /** Claude Code only. Disable all built-in tools for an MCP-only launch. */
  readonly disableNativeBuiltins?: boolean;
  /** Forwarded verbatim to `RuntimeBuildOptions.settingSources` (an empty list = load none of the CLI's settings layers). */
  readonly settingSources?: readonly string[];
  /** Forwarded verbatim to `RuntimeBuildOptions.settings` (extra settings JSON or file path for this run). */
  readonly settings?: string;
  /** Forwarded verbatim to `RuntimeBuildOptions.chromeIntegration`; `undefined` = no browser-integration flag. */
  readonly chromeIntegration?: boolean;
}

export interface AgentExecutor {
  /**
   * Stop live chats matching `chatId`/`principalId` (all when both are absent). `idleOnly` stops only
   * chats with no owner turn running. `afterTurn` also schedules retirement for active chats once
   * their turn settles. Both keep peer addresses. `shutdown` also refuses new live chats.
   * Provided by the default executor.
   */
  closeLiveChats?(input: { chatId?: string; principalId?: string; idleOnly?: boolean; afterTurn?: boolean; shutdown?: boolean }): Promise<void>;
  /** @deprecated One-release alias of `closeLiveChats`. */
  closeWarmSessions?(input: { chatId?: string; principalId?: string; idleOnly?: boolean; afterTurn?: boolean; shutdown?: boolean }): Promise<void>;
  /**
   * Spawns `agentId`'s CLI for `runId`, wires its stdout/stderr into
   * `lifecycle.emit()`, and resolves once the child process is confirmed
   * spawned (fire-and-forget from there — see index.ts module doc). Callers await
   * `lifecycle.waitForTerminal(runId)` separately for completion.
   *
   * Earlier executor behavior:
   * On a local single-principal executor, omitting `liveChat` defaults the chat identity
   * to `cwd` and the host-supplied `resumeSessionId` or `newSessionId`; `liveChat: false` opts out.
   *
   * Now supply a trusted `liveChat` identity or its legacy `warmChat` alias for live reuse.
   * Native session IDs alone resume CLI history in a fresh process.
   * @throws {@link AgentExecutorError} on every failure path — the
   * underlying run is always already transitioned to `'failed'` via
   * `lifecycle.finish()` before this rejects (see index.ts module doc's Invariant).
   */
  run(requiredArgs: Pick<AgentExecutorRunInput, "runId" | "agentId" | "prompt" | "cwd">, optionalArgs?: Pick<AgentExecutorRunInput, "approvedSchedule" | "approvals" | "liveChat" | "warmChat" | "filesystemRoot" | "filesystemAccess" | "model" | "resumedModelId" | "resumedModelWasDefault" | "reasoning" | "nativeToolAccess" | "nativeCapabilities" | "cliParity" | "permissionMode" | "imagePaths" | "imageContents" | "extraAllowedDirs" | "readOnlyExtraDirs" | "uploadRoot" | "credentialEnv" | "env" | "resumeSessionId" | "coldStartContext" | "newSessionId" | "disallowedTools" | "allowedTools" | "disableNativeBuiltins" | "settingSources" | "settings" | "chromeIntegration" | "subagentStartContext" | "argvPromptVariants" | "systemPromptOverlay" | "replyLength"> & AgentConfigHomeOptions): Promise<void>;
  /**
   * Delivers a message the human sent while `runId` is going straight into its live agent process
   * (see {@link UserMessageDelivery} for each outcome). A stream-json agent queues the message
   * directly without interrupting tools. This settles on write acceptance; consumption is reported
   * separately by UUID receipts. It never waits on the agent's reply.
   * Optional `imageContents` contains host-authorized pixels, encoded exactly as in an idle send.
   */
  sendUserMessage(requiredArgs: { readonly runId: string; readonly text: string; readonly id?: string; readonly attachmentIds?: readonly string[] }, optionalArgs?: { readonly imageContents?: readonly MessageAttachmentImage[] }): Promise<UserMessageDelivery>;
  /** Trusted transport supplies the credential-bound run, never model arguments. No I/O or waiting. */
  claimUserMessages(input: { readonly runId: string; readonly via: MessageRelayVia }, options?: Record<string, never>): readonly RelayedUserMessage[];
}

/**
 * What {@link AgentExecutor.sendUserMessage} did with a mid-run message:
 * - `'delivered'` — the message was queued without interruption into the live
 *   session; the agent answers it next, in the same process and session.
 * - `'unsupported'` — the run is live, but its agent has no way to take input mid-run (its prompt
 *   is plain text or an RPC request). Queue attachment turns intact after the reply; text-only
 *   turns retain the next-turn queue fallback.
 * - `'not-running'` — no live process will accept it: an unknown run, a finished one, or one whose
 *   last turn already ended and closed stdin. The run is ending; the host should send it next.
 */
export type UserMessageDelivery = 'delivered' | 'unsupported' | 'not-running';

/** Process discovery is a getter; process collection and stopping accept explicit host inputs. */
export type CollectProcessTreePidsPort = (args: { readonly processes: ProcessSnapshot[]; readonly rootPids: Array<number | null | undefined> }) => number[];

export type StopProcessesPort = (args: { readonly pids: Array<number | null | undefined> }) => Promise<StopProcessesResult>;

export interface TerminateChildTreeDeps {
  readonly listProcessSnapshots: () => Promise<ProcessSnapshot[]>;
  readonly collectProcessTreePids: CollectProcessTreePidsPort;
  readonly stopProcesses: StopProcessesPort;
}

/**
 * Which step reported a contained failure through `onCleanupFailure` (SEC-007).
 *
 * The first three come from {@link terminateChildTreeBestEffort} (process-tree teardown). The last
 * three cover tool cancellation, staged-file removal and the host's own `classifyFailure`.
 * These fallible steps between a child's `'close'` and `finish()` must never prevent the terminal
 * transition, and none may fail silently either. See each close handler.
 */
export type AgentCleanupFailurePhase =
  | 'cancel'
  | 'acp-attach-failure'
  | 'acp-release'
  | 'pi-rpc-attach-failure'
  | 'tool-cancellation'
  | 'staged-file-cleanup'
  | 'failure-classification';

export interface AgentCleanupFailureContext {
  readonly runId: string;
  readonly phase: AgentCleanupFailurePhase;
  /**
   * The child's pid. `undefined` only for the post-close phases on a child that never had one
   * assigned (a spawn that produced no process): those phases are about this run's own bookkeeping
   * rather than about signalling a process, so an absent pid is reportable rather than a
   * contradiction.
   */
  readonly pid: number | undefined;
  readonly error: unknown;
}

/** A small handle `writePromptToStdin` uses to close stdin exactly once, shared with the `turn_end`-triggered close inside {@link wireChildLifecycle}. */
export interface StdinCloseHandle {
  ownerMessageId?: string;
  /** Prepared pixels ride on the initial stdin message without reopening filesystem tools or
   * serializing base64 into text. Native argv/ACP/pi transports keep their existing image path. */
  imageContents?: readonly MessageAttachmentImage[];
  closeStdinOnce(): void;
  /** Journals a sent-to-stdin byte chunk, queued through the same FIFO {@link wireChildLifecycle} already uses for emitted events. No-op when no journal was configured (see `CreateAgentExecutorOptions.journal`). */
  recordSentBytes(content: string): void;
  /** Queues a mid-run user message into this child's open stdin — see {@link AgentExecutor.sendUserMessage}. */
  sendUserMessage(input: { text: string; id?: string; attachmentIds?: readonly string[] }, options?: { imageContents?: readonly MessageAttachmentImage[] }): Promise<UserMessageDelivery>;
}

/**
 * Gap 3 (capability-routed continuation transport) — host-owned config for the
 * `'stdin-injection'` transport (claude/codebuddy only; see
 * `resolveContinuationTransport`'s doc). **Absent by default, and absent means
 * zero behavior change**: with no `ContinuationOptions`, every `turn_end`
 * closes stdin exactly as it always has (v1 behavior, unconditionally).
 *
 * `autonomousToolNames` is this task's answer to the debate's Unresolved
 * Delta (how does the loop distinguish "the agent is continuing
 * autonomously" from "the agent is waiting on a human"): rather than
 * inferring intent from the stream, the *host* pre-declares which tool
 * names are safe to auto-resolve and re-inject without a human in the loop.
 * A `tool_use` whose name is not in this set is left exactly as it was
 * before gap 3 — stdin closes, the run proceeds to its normal terminal
 * state — even though a `stopReason: 'tool_use'` was observed. This sidesteps
 * building unproven intent-detection: nothing auto-continues unless a host
 * has explicitly vetted that specific tool as autonomous-safe. A
 * human-facing "ask the user a question" tool is simply never added to this
 * set; `packages/chat/src/core/question-form.ts`'s existing text-tag
 * mechanism (a new `Run` per turn, not mid-turn injection) already covers
 * that case without needing this transport at all.
 */
export interface ContinuationOptions {
  /** Injected tool results are authorized through this — the same deny-by-default gate every other tool execution path in this codebase uses. No parallel authorization path. */
  readonly toolExecutor: ToolExecutor;
  /** The principal an injected tool call is authorized as. */
  readonly principal: Principal;
  /** Tool names this host has pre-classified as safe to auto-resolve without human involvement. See this interface's own doc for why this — not stream-inferred intent — is gap 3's answer to the human-in-the-loop pause question. */
  readonly autonomousToolNames: ReadonlySet<string>;
}

/**
 * Gap 3, part 2 (MCP-callback continuation transport — the spawn-time half the spike's own
 * commit message named as undone: "Item 4 ... NOT done yet"). `resolveContinuationTransport`
 * already resolves `'mcp-callback'` for every def with `externalMcpInjection !== undefined`, but
 * the executor did not originally *act* on that resolution — `execute_delegated_tool`
 * (`@jini-ai/mcp`'s `../server/tools/delegated-tool.ts`) only does anything useful once the spawned
 * CLI's own client actually launches `jini-mcp` as its MCP server subprocess.
 *
 * **All six declared strategies are wired.** These options describe *one* bridge server
 * (`command`/`args`/`daemonUrl`/`credential`); which transport carries it to a given child is that
 * def's own `externalMcpInjection` declaration, and each of the six has exactly one
 * implementation in `mcp-bridge.ts` — see {@link buildMcpBridgeDelivery}, which is the single dispatch point.
 * The interface name predates the other five mechanisms and is kept for API compatibility with
 * `@jini-ai/server`'s `agentExecutor` passthrough; it is no longer `.mcp.json`-specific.
 *
 * **Host-resolved, not this package's to know.** `command`/`daemonUrl` have no default the way
 * `journal`/`continuation`/`classifyFailure` don't either — there is no "real" install layout or
 * loopback URL this package could assume on a caller's behalf (matching every other seam on this
 * interface that defaults to *nothing* rather than a real implementation).
 */
/** A private per-run listener; its token authorizes this endpoint, never daemon callbacks. */
export interface McpHttpEndpoint {
  readonly url: string;
  readonly token: string;
  close(required: Record<string, never>, optional?: Record<string, never>): Promise<void>;
}

/** Optional routes served to a run callback credential. Ports opt in only for routes they mount. */
interface McpRunHelperOptions {
  /** The authenticated live run's context. The host must not answer with another conversation's context. */
  readonly activeContext?: boolean;
  /** The start, status and cancel routes, authorized for this callback caller. */
  readonly runManagement?: boolean;
  /** The registered agent list route. */
  readonly agentList?: boolean;
}

export interface McpJsonInjectionOptions extends RunHomeSeams, McpRunHelperOptions {
  /** The callback listener serves the authenticated descriptor batch endpoint. */
  readonly batchToolDescriptors?: boolean;
  /** The callback listener serves `runToolRefreshRoutes`, so the stdio child can pick up servers
   * connected mid-run. Leave unset when a run's tools are fixed when it starts. */
  readonly federationRefresh?: boolean;
  /** Allow the stdio child to emit payload-free timing on its diagnostic stderr. */
  readonly mcpStartupTiming?: boolean;
  /** Component discovery is advertised only when the host opts in. */
  readonly componentCatalog?: boolean;
  /** Whether the host serves its claim route. Engine support alone does not make it reachable. */
  readonly messageRelay?: boolean;
  /** The trusted host owns authorization and human confirmation for bridge calls. Codex may
   * approve the jini MCP transport without its own prompt; this grants no target-tool permission.
   * Omission preserves the CLI's default approval behavior. Applies only to the jini bridge. */
  readonly toolApprovalOwner?: 'host';
  /** Required HTTP refuses launch when unavailable; omission retains prelaunch stdio fallback. */
  readonly httpPolicy?: 'required';
  /** Optional transport port. A required HTTP policy refuses launch when preparation fails.
   * The host keeps callback credentials in memory; only this endpoint capability reaches the CLI.
   * The HTTP host owns its descriptor fetch and timing policy; the stdio flags describe a child
   * callback endpoint and child stderr that do not exist on this transport. */
  readonly prepareHttp?: (required: { readonly runId: string }, optional?: McpRunHelperOptions & { readonly messageRelayNonce?: string; readonly startupToolIds?: readonly string[]; readonly diagnosticToolIds?: readonly string[]; readonly componentCatalog?: boolean }) => Promise<McpHttpEndpoint>;
  /** Read current host-registered tool IDs at launch, outside model-controlled input. */
  readonly diagnosticToolIds?: () => readonly string[];
  /**
   * Visible registry IDs to resolve before the bridge's first tools/list, including for clients
   * whose mid-run refresh is unverified. Independent of diagnostic/redaction IDs; this grants
   * no execution permission. The bridge fetches authoritative descriptors using the run credential.
   * @example startupToolIds: ({ runId }) => visibleToolsForRun(runId).map(tool => tool.id)
   */
  readonly startupToolIds?: (requiredArgs: { readonly runId: string }, optionalArgs?: Record<string, never>) => readonly string[];
  /** Probe a reported bridge failure before emitting its error. @default true when injection is configured. */
  readonly probeOnFailure?: boolean;
  /** Absolute path (or PATH-resolvable name) to the `jini-mcp` bin entry (`packages/mcp/src/bin/serve.ts`) this driver tells the spawned CLI to launch as its own MCP server subprocess. */
  readonly command: string;
  /** Extra argv for `command`. @default [] */
  readonly args?: readonly string[];
  /**
   * Extra env for the bridge child, for hosts whose `command` is not a plain Node binary. An Electron
   * host passes `{ ELECTRON_RUN_AS_NODE: '1' }`: its `process.execPath` is the app itself, which boots
   * as a GUI app without that flag and never speaks MCP. `buildAgentEnv`'s allowlist strips the
   * host's own copy from the CLI, so it can only reach the bridge through here. `JINI_*` keys are
   * ignored: the run id, callback URL and token are this driver's to set. @default {}
   */
  readonly env?: Readonly<Record<string, string>>;
  /** The daemon's own loopback base URL the spawned `jini-mcp` process calls back into via `JINI_DAEMON_URL` (see `packages/mcp/src/bin/serve.ts`'s `DAEMON_URL_ENV_VAR`). */
  readonly daemonUrl: string;
  /**
   * Mints the bearer credential this run's `jini-mcp` child presents on its callbacks, delivered to
   * the child through `JINI_DAEMON_TOKEN`. Omit it and the child is spawned exactly as before, with
   * no token env var at all — so this is additive for every existing host.
   *
   * **A resolver, not a string, and deliberately so.** A host's `McpJsonInjectionOptions` is built
   * once when it composes its executor — before any run exists. A plain string field could therefore
   * only ever carry one boot-wide secret shared by every run, which defeats the point: the reason to
   * hand the child a credential at all is that it can be scoped to the one run it was spawned for and
   * stop working when that run ends. Taking `runId` here is what makes a per-run credential
   * expressible.
   *
   * May be async so a host can mint through a keystore or signing service. Resolution happens in
   * `writeMcpJsonForRun`, which is already async and already effectful; `buildMcpJsonServerEntry`
   * stays pure and synchronous and receives the resolved value.
   *
   * Never hand this the host's own inbound API token. The child is the least-trusted participant in
   * the run — it is reachable by whatever the spawned CLI does — so its credential should authorize
   * its own callback route and nothing else.
   *
   * @throws Anything the host's own minting throws. `run()` turns a rejection into a pre-spawn
   * `AGENT_SPAWN_FAILED` failure rather than spawning a child that cannot authenticate.
   */
  readonly credential?: ({ runId }: { readonly runId: string }) => string | Promise<string>;
  /** Reads the project's own `cwd/.mcp.json` so this driver merges its servers in rather than dropping them. Rejecting (ENOENT or otherwise) is treated as "no existing file" — see `writeMcpJsonForRun`. This file is only ever *read*. @default the real `fs.promises.readFile` (utf8) */
  readonly readFile?: ({ path }: { readonly path: string }) => Promise<string>;
  /** Writes the merged content to this run's own config path (see {@link mcpJsonPathForRun}), never to the project's `.mcp.json`. @default the real `fs.promises.writeFile` (utf8) */
  readonly writeFile?: ({ path, content }: { readonly path: string; readonly content: string }) => Promise<void>;
  /**
   * Removes this run's config file once the run is over — it holds a live per-run bearer token, so
   * leaving it behind is the same class of confidentiality gap as a leaked prompt file (see
   * `WireChildLifecycleContext.cleanupStagedFiles`). Called on the close handler and on every
   * pre-spawn/spawn-failure path, and a rejection is reported rather than allowed to strand the run.
   * @default `fs.promises.rm(path, { force: true })` — already-gone is success, not an error.
   */
  readonly removeFile?: ({ path }: { readonly path: string }) => Promise<void>;

}

/**
 * What one run's MCP bridge turns into, discriminated by the delivery mechanism its def declared.
 * Exactly one variant is produced per run, and each variant carries only what its own consumer
 * needs — so a consumer cannot accidentally read another mechanism's payload.
 */
export type McpBridgeDelivery =
  /** `'claude-mcp-json'` (claude, codebuddy): a `.mcp.json` staged into the run cwd, whose path the def's `buildArgs` passes as `--mcp-config`. */
  | { readonly kind: 'claude-mcp-json'; readonly mcpJsonPath: string; readonly serverEntry: McpJsonServerEntry }
  /** `'acp-merge'` (the 9 ACP-native defs): `mcpServers` entries for the ACP `session/new` params. */
  | { readonly kind: 'acp-merge'; readonly mcpServers: readonly AcpMcpServerInput[] }
  /** A serialized configuration document delivered through one environment variable. */
  | { readonly kind: 'env-content'; readonly envVarName: string; readonly serverEntry: McpJsonServerEntry }
  /**
   * `'codex-toml'` (codex): no path yet — unlike `'claude-mcp-json'`'s `mcpJsonPath`, the scratch
   * `CODEX_HOME` directory is created with `fs.mkdtemp` (a real, non-deterministic filesystem
   * effect — see `McpJsonInjectionOptions.mkdtemp`'s own doc for why), so it cannot be computed by
   * this delivery's pure, synchronous dispatch. `prepareCodexHomeIfNeeded` stages it separately and
   * reports the resulting path back into `childEnv.CODEX_HOME` directly, never through this type.
   */
  | { readonly kind: 'codex-toml'; readonly serverEntry: McpJsonServerEntry }
  /**
   * `'env-passthrough'` (antigravity): the bridge entry's `env` triple (`JINI_RUN_ID`/
   * `JINI_DAEMON_URL`/`JINI_DAEMON_TOKEN`) is set directly on the spawned CLI's own OS
   * environment — no config document, no file, no CLI-specific schema. Correct only because this
   * strategy's CLI already inherits its own env down to the stdio MCP child it launches for a
   * server registered once, globally, out of band (see `types.ts`'s own doc on this strategy).
   */
  | { readonly kind: 'env-passthrough'; readonly serverEntry: McpJsonServerEntry };

/**
 * Gap 4 of the run/chat orchestration Final Recommendation: what
 * `classifyFailure` (see `CreateAgentExecutorOptions.classifyFailure`) is
 * given to decide whether a `'failed'` run is `resumable`. `code`/`signal`
 * are the only *content-level* signals cheaply available at every one of the
 * three lifecycle-wiring close handlers without new stderr/stdout buffering
 * machinery (a host wanting output-pattern-based classification, the way
 * OD's own ~20-vendor text-matching classifier worked, would need its own
 * listener for that — an honest scope limit, not an oversight).
 *
 * `sideEffects` (2026-07-22) carries the two `RunRetrySideEffectState` fields
 * every `wire*Lifecycle` driver already tracks live from the translated
 * agent-event stream it's processing anyway — `userVisibleOutputSeen` (a
 * non-empty `text_delta`/`thinking_delta`) and `toolCallSeen` (a `tool_use`)
 * — so `decideSafeRunRetry`'s matching suppression guards are genuinely
 * exercised, not permanently dead code. Two related fields are deliberately
 * absent: `cancelRequested` is never included because it's structurally
 * always `false` by the time a classifier runs at all (a cancelled run's
 * status already routes to `'cancelled'` before `classifyFailure` is ever
 * consulted — see each `wire*Lifecycle` close handler); `artifactWriteSeen`/
 * `liveArtifactSeen` have no real signal to derive them from at all —
 * `@jini-ai/protocol`'s `RunAgentEventPayload` union (`events.ts`) has no
 * `'artifact'`/`'live_artifact'` event kind yet (Jini's own generalized
 * GenUI/artifact surface isn't built — see this repo's "A2UI full protocol
 * deferred" scope note), unlike OD, which `RunRetrySideEffectState`'s shape
 * was carried over from.
 */
export interface FailureClassificationContext {
  readonly runId: string;
  readonly agentId: string;
  readonly code: number | null;
  readonly signal: string | null;
  readonly sideEffects: Pick<RunRetrySideEffectState, 'userVisibleOutputSeen' | 'toolCallSeen'>;
}

/**
 * Host-owned failure classifier — gap 4. Decides, for one specific
 * `'failed'` run, whether `RunLifecycle.finish()`'s `resumable` flag should
 * be `true`. Never consulted for `'succeeded'`/`'cancelled'` outcomes, and
 * never consulted for a pre-spawn failure (`failBeforeSpawn`'s call sites) —
 * those represent failures where no child process ever ran, so there is
 * nothing a classifier could meaningfully examine.
 */
export type ClassifyFailure = (context: FailureClassificationContext) => boolean | Promise<boolean>;

export interface CreateAgentExecutorOptions extends ClaudeExecutorOptions {
  /** Optional explicit model for OpenCode Default. Omission uses a live free offer. */
  readonly openCodeDefaultModel?: string;
  /** Stored owner selections scoped to this site and run, resolved again before each launch. */
  readonly readFolderGrants?: (input: { runId: string; filesystemRoot: string }) => Promise<readonly string[]>;
  /**
   * Asked before the person's own MCP tools spend, post, send or delete, so the host can show a card
   * (`createPersonalToolApprovalGate` from `@jini-ai/mcp/federation/approvals`). Omit to leave those
   * calls to the CLI. An agent whose live session can ask takes one for a single turn when the run keeps
   * no chat process. A launch that can not ask (another agent, or a launch the live
   * session can not take over) says so with a `personal_tool_approval_unsupported` status, or with
   * `personal_tool_approval_refused` when it carries `ask` rules with nobody to ask, which refuses them.
   */
  readonly personalToolApproval?: import('@jini-ai/core').PersonalToolApprovalPort;
  /** Read the persisted preferences for this run's authenticated operator. */
  readonly readAgentBehavior?: (input: { runId: string }) => Promise<import('@jini-ai/core/settings').AgentBehaviorSettings>;
  /**
   * Hold native delete requests for the host's answer during an owner turn. When the agent supports
   * this but its live session does not start, the run is refused (`DELETE_APPROVAL_UNAVAILABLE`).
   * Only if `readAgentBehavior` reports the user's `allowDeleteWithoutApproval` switch as on does it
   * go one-shot with no delete card, under the CLI's usual permissions, and say so with a
   * `native_delete_approval_unsupported` status. A host that passes neither this port nor
   * `personalToolApproval` is refused the same way when a run has full CLI access and the
   * person's own MCP servers on. Both are on unless the run turns one off.
   */
  readonly nativeDeleteApproval?: import('@jini-ai/core/contracts/agents/live-chat-session').DeleteApprovalPort;
  /** Keep each chat's agent up between turns ("Always on") and relay the local peer mailbox. */
  readonly liveChats?: import('./live-chat/options.js').LiveChatsOptions;
  /** @deprecated One-release alias of `liveChats` (one-hour idle, legacy `persist` record shape). Ignored when `liveChats` is set. */
  readonly [legacyWarmOption]?: LegacyWarmOptions;
  /** Negotiated v1 only; share with bridge/lifecycle. Absent preserves legacy diagnostics/echoes. */
  readonly delegatedResultCorrelation?: DelegatedResultCorrelation;
  /** Required with correlation + byte journal: exact stdout blobs and durable reference records. */
  readonly stdoutJournalBlobs?: StdoutJournalBlobPort;
  /** Host environment snapshot; baseline spawn keys and source config paths are allowlisted. Required: the executor never reads the ambient process env. */
  readonly hostEnv: NodeJS.ProcessEnv;
  /** The host's OS-facing implementations (spawn, process control, file lock, atomic writer, command shell). */
  readonly runtime: AgentExecutorRuntimePorts;
  /** Configure the sibling guard for bundled hosts, or opt out of parent-death monitoring. */
  readonly processSupervisor?: {
    readonly supervisorPath?: string;
    readonly wrapper?: 'sibling' | 'none';
  };
  /** The agent runtime the launcher consumes: definitions, launch resolution, sessions, stream parsers, model resolution, filesystem policy. Required: daemon has no default runtime. The binding (usually `createAgentRuntimeBindings`) owns the runtime state, the host env names and the Codex/Pi definition policies. */
  readonly agentRuntime: AgentRuntimePort;
  readonly lifecycle: RunLifecycle;
  /** Diagnostic bridge probe; independent of the agent spawn seam. @default the real MCP initialize probe, spawned through `runtime.spawn`. */
  readonly probeMcpBridge?: McpBridgeProbe;
  /**
   * Host-owned policy for ACP agents' native tool calls. The ACP agent still
   * executes its own selected option; Jini-registered tool execution belongs
   * to `createDelegatedToolBridge`, not this permission callback.
   */
  readonly acpPermissionHandler?: AcpPermissionHandler;
  /** Host-owned sink for a process-tree cleanup failure (SEC-007) — e.g. EPERM stopping descendants. @default logs a redacted diagnostic via `console.error` */
  readonly onCleanupFailure?: (context: AgentCleanupFailureContext) => void;
  readonly logger?: Pick<Logger, "warn">;
  readonly reporter?: Pick<ErrorReporter, "record">;
  /**
   * Gap 1's byte-journal (`packages/daemon/src/continuation/journal.ts`) — records every byte
   * this driver sends to or receives from a child agent process, independent of and prior to any
   * parsed/translated event. Covers `writePromptToStdin` (sent) and every `child.stdout`/
   * `child.stderr` `'data'` handler this driver owns (received); does not cover ACP/pi-rpc's own
   * prompt delivery, which happens inside their respective attach functions' own transport, out
   * of this driver's direct view — see `WireAcpLifecycleContext.journal`'s doc.
   * @default no journal — recording is entirely opt-in, unlike every other seam on this
   * interface (which default to a real implementation): there is no generic "real" journal
   * storage this package can default to without a caller-supplied `EventLog` instance.
   */
  readonly journal?: RunByteJournal;
  /**
   * Gap 3's stdin-tool-result injection config — see `ContinuationOptions`'s own doc, especially
   * on why `autonomousToolNames` (not stream-inferred intent) is this task's answer to the
   * human-in-the-loop pause question.
   * @default undefined — every `turn_end` closes stdin unconditionally, byte-identical to
   * pre-gap-3 behavior. Opt-in only, like `journal`: there is no safe default allowlist of
   * "tools okay to auto-continue without a human" this package can supply on a caller's behalf.
   */
  readonly continuation?: ContinuationOptions;
  /**
   * Gap 4's failure classifier — see `ClassifyFailure`'s own doc.
   * @default undefined — every `'failed'` run stays `resumable: false`, byte-identical to
   * pre-gap-4 behavior. No default classifier exists: OD's own ~20-vendor-CLI text-matching
   * failure classifier was deliberately never ported (see index.ts module doc), so there is no
   * generic "real" classification logic this package could supply on a caller's behalf.
   */
  readonly classifyFailure?: ClassifyFailure;
  /**
   * Gap 3, part 2's spawn-time `.mcp.json` injection — see {@link McpJsonInjectionOptions}'s own
   * doc for the full design (why only `'claude-mcp-json'`-injection defs, why host-resolved).
   * @default undefined — no `.mcp.json` is written and no filesystem access beyond what already
   * happened (prompt-file staging) occurs on this path, byte-identical to pre-this-task behavior.
   * Opt-in only, like `journal`/`continuation`/`classifyFailure`: there is no safe default
   * `command`/`daemonUrl` this package could assume on a caller's behalf.
   */
  readonly mcpJsonInjection?: McpJsonInjectionOptions;

  /**
   * The name this host's tool server is registered under in a CLI settings file that is shared with
   * other apps (`env-passthrough` delivery): the run's permission grant is written for
   * this name. Register the server under the same name (`createInheritedMcpPreparation`'s `serverName`).
   * 1 to 32 letters, digits, `-` or `_`, with no `__`; checked when the executor is created. Per-run
   * configs keep `jini`, where no other app can collide with it.
   * @default 'jini'
   */
  readonly mcpServerName?: string;
  /** Inherit personal CLI config by default. A reader is sampled once per CLI launch. */
  readonly cliIsolation?: 'app' | 'inherit-user' | (() => 'app' | 'inherit-user' | Promise<'app' | 'inherit-user'>);
  readonly processRecorder?: Partial<Pick<import('@jini-ai/core/contracts/observability').ObservabilityPort,
    'recordFinished' | 'activeTraceparent' | 'reportError'>> | undefined;
  /** Receives payload-free launch and child-driven stream marks. Do not do blocking I/O here. */
  readonly startupSpanSink?: StartupSpanSink;
  /** Monotonic milliseconds for startup measurement. Defaults to the process monotonic clock. */
  readonly startupNowMs?: () => number;
  /**
   * Ceiling on how many bytes of a `'until-close'` def's stdout this driver will hold in memory
   * before it stops accumulating and reports the shortfall — see
   * {@link DEFAULT_BUFFERED_STDOUT_MAX_BYTES} for the threat this closes and why 8 MiB.
   * @default {@link DEFAULT_BUFFERED_STDOUT_MAX_BYTES}
   */
  readonly bufferedStdoutMaxBytes?: number;
  /**
   * Host-owned system-prompt overlay — see `prompt-augmenter.ts`'s own doc for why this seam
   * exists (product-specific discovery/behavior instructions that don't belong in the engine).
   * When present, `systemOverlay()` is called once per `run()` and its result (if non-null) is
   * threaded through to `buildArgs` as `RuntimeBuildOptions.systemPromptOverlay` — a def with no
   * append-system-prompt mechanism ignores it.
   * @default undefined — no host overlay is requested.
   */
  readonly promptAugmenter?: PromptAugmenter;
}

/** `createAgentExecutor`'s internal `failBeforeSpawn` — a nested closure over `lifecycle`, so every extracted `run()` phase below takes it as an explicit injected collaborator rather than reaching for a module-level one. */
export type FailBeforeSpawn = (args: { readonly runId: string; readonly code: AgentExecutorErrorCode; readonly message: string; readonly details?: AgentExecutorErrorDetails; readonly cause?: unknown }) => Promise<never>;

/**
 * {@link resolveSystemPromptOverlayDelivery}'s decision, threaded out of that one resolver to every
 * channel that can actually carry the overlay to the CLI.
 *
 * **Why `promptPrefix` exists alongside `prompt`.** `prompt` is the composed prompt with the
 * fallback prefix already applied, and is what `buildArgs`, the staged prompt file, and a
 * `promptViaStdin` def's stdin all receive. But the two RPC transports (`runAcpDispatch`,
 * `runPiRpcDispatch`) deliberately send `run()`'s *raw* `input.prompt`, not the image-delivery
 * rewrite this resolver was handed — those defs deliver images through their own native protocol
 * and must never also get `'prompt-path'`'s appended paths (see `resolveImageDeliveryAndArgvBudget`'s
 * call site in `run()` for that hazard). Handing them `prompt` would silently couple them to the
 * image rewrite; handing them `promptPrefix + input.prompt` applies exactly this resolver's overlay
 * decision to exactly the prompt text they were already sending.
 *
 * **The no-double-delivery invariant.** `promptPrefix` is a non-empty string on exactly one path —
 * the universal fallback, the only strategy that carries the overlay *in the prompt text*. Every
 * supported native strategy and every absent-overlay case returns `''`. A denied native
 * capability uses the delimited fallback, including on resumed sessions. A def that receives the
 * overlay through argv, an env var, or a staged config file never also receives it inline. A
 * transport therefore does not need to know which strategy applies: applying `promptPrefix`
 * unconditionally is correct precisely because the resolver already zeroed it where it must not
 * apply.
 */
export interface SystemPromptOverlayDelivery {
  /**
   * The text to prepend to whatever prompt a transport is about to send — `''` for every def whose
   * overlay rides another channel, so it is always safe to apply unconditionally. See this
   * interface's own doc for why callers with their own prompt text use this rather than `prompt`.
   */
  readonly promptPrefix: string;
  /** `promptPrefix` already applied to the prompt this resolver was handed. */
  readonly prompt: string;
  /** Extra argv to append to `buildArgs`' own result for native flag/config delivery. */
  readonly extraArgs: readonly string[];
  /** Env vars to merge into the spawn env — non-empty only for `'env-var'`. */
  readonly envOverrides: Readonly<Record<string, string>>;
  /** Plain-words diagnostic logged once per launch when a native capability is unavailable. */
  readonly warning?: string;
}

/** {@link prepareSystemPromptOverlayFileIfNeeded}'s result. */
export type PreparedSystemPromptOverlayFile = {
  /** Absolute path to the staged file, ready to merge into a `config-instructions-file` def's `instructions` array. */
  readonly path: string;
  /** Recursively removes the staged directory. Safe to call more than once. */
  readonly cleanup: () => Promise<void>;
};

/** {@link spawnAgentChildProcess}'s result — a discriminated union rather than a thrown/rejected outcome so the call can stay synchronous; see that function's doc for why. */
export type SpawnAgentChildProcessResult =
  | { readonly kind: 'ok'; readonly child: ChildProcess }
  | { readonly kind: 'error'; readonly error: unknown };
