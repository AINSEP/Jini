import { readTrackerValue } from '@jini-ai/core/errors/idioms';
import { traceIdsFromTraceparent } from '@jini-ai/core/contracts/observability';
import type { ChildProcess } from 'node:child_process';
import type { ModelCatalogSnapshot, RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { applyImagePromptDelivery, type ImagePromptDelivery } from '../image-prompt-delivery.js';
import type { AgentRuntimePort } from '../ports/agent-runtime.js';
import { MASK_RUN_TEXT, type MaskingLifecycle } from '../run-exact-secrets.js';
import { runAcpDispatch } from './acp-events.js';
import { writePromptToStdin } from './child-input.js';
import { wireChildLifecycle } from './child-lifecycle.js';
import { bindChildIoReporter } from './event-cleanup.js';
import type {
  AgentExecutorRunInput,
  ChildDrivenStreamFormat,
  McpBridgeDelivery,
  StdinCloseHandle,
  SupportedStreamFormat,
  SystemPromptOverlayDelivery,
} from './contracts.js';
import type { ExecutorScope, StagedLaunch } from './launch.js';
import { acpPersonalToolPermission } from './acp-personal-tools.js';
import { liveChatOf } from './live-chat/registry.js';
import { personalToolBinding } from './live-chat/personal-tools.js';
import { turnChat } from './live-chat/single-turn.js';
import { probeMcpBridge } from './mcp-bridge-probe.js';
import { supportsMessageRelay, type RunMessageRelay } from './message-relay.js';
import { runPiRpcDispatch } from './pi-rpc-events.js';

/** A relay needs both a delivered bridge and a runtime that understands it. Pure, O(1). */
function canRegisterRunMessageRelay({ scope, def, mcpBridge, httpMcp }: {
  scope: ExecutorScope; def: RuntimeAgentDef; mcpBridge: McpBridgeDelivery | null; httpMcp: boolean;
}, _options = {}): boolean {
  return (mcpBridge !== null || httpMcp === true)
    && supportsMessageRelay({ def }, { hostServesClaims: scope.options.mcpJsonInjection?.messageRelay === true });
}

/** Named predicate replacing an inline `streamFormat === 'acp-json-rpc' || streamFormat === 'pi-rpc'` check — the two formats that own their own prompt/event protocol and skip `wireChildLifecycle`. */
export function isStdinDrivenFormat(args: { readonly streamFormat: SupportedStreamFormat }): args is { readonly streamFormat: ChildDrivenStreamFormat } {
  const { streamFormat } = args;
  return streamFormat !== 'acp-json-rpc' && streamFormat !== 'pi-rpc';
}

/** Keep receiver-bound runtime identity and process cleanup identical across the three drivers. */
function driverLifecycleDeps({ scope, cleanupStagedFiles }: { scope: ExecutorScope; cleanupStagedFiles: () => Promise<void> }, _options = {}) {
  return {
    modelRecovery: scope.modelRecovery, lifecycle: scope.lifecycle, ...scope.processTree, cleanupStagedFiles,
    identityKind: (required: Parameters<AgentRuntimePort['models']['identityKind']>[0]) => scope.agentRuntime.models.identityKind(required),
    onCleanupFailure: scope.onCleanupFailure, journal: scope.options.journal,
    reportIo: bindChildIoReporter({ logger: scope.logger, reporter: scope.options.reporter }),
    classifyFailure: scope.options.classifyFailure, startupTrace: scope.startupTrace,
  };
}

function runInputOptions({ scope, input, def, mcpBridge, httpMcp, modelCatalog }: {
  scope: ExecutorScope; input: AgentExecutorRunInput; def: RuntimeAgentDef; mcpBridge: McpBridgeDelivery | null;
  httpMcp: boolean; modelCatalog: ModelCatalogSnapshot | undefined;
}, _optional = {}) {
  return {
    ...(scope.options.delegatedResultCorrelation ? { delegatedResultCorrelation: scope.options.delegatedResultCorrelation } : {}),
    ...(scope.options.stdoutJournalBlobs ? { stdoutJournalBlobs: scope.options.stdoutJournalBlobs } : {}),
    ...(canRegisterRunMessageRelay({ scope, def, mcpBridge, httpMcp }) ? { registerMessageRelay: (relay: RunMessageRelay) => scope.liveRunRelays.set(input.runId, relay) } : {}),
    ...(input.model ? { startingModel: input.model } : {}),
    resumeSessionId: input.resumeSessionId,
    ...(modelCatalog ? { modelCatalog } : {}),
  };
}

/** The probe's stderr is masked with the same exact secrets as the run's failure text. */
export function bridgeProbeOptions(lifecycle: ExecutorScope['lifecycle'], runId: string): { maskText?: (required: { readonly text: string }) => string } {
  const mask = (lifecycle as ExecutorScope['lifecycle'] & MaskingLifecycle)[MASK_RUN_TEXT];
  return mask === undefined ? {} : { maskText: ({ text }) => mask({ runId, text }) };
}

export function wireRunInput({ warm, scope, input, def, streamFormat, child, modelCatalog, cleanupStagedFiles, writtenMcpJsonPath, mcpBridge, httpMcp, resolveBridgeProbeEntry, newMessageId, scratchSession, childEnv, nativeDeleteReady }: { warm?: import('./live-chat/session.js').LiveTurn; scope: ExecutorScope;
  input: AgentExecutorRunInput; def: RuntimeAgentDef; streamFormat: SupportedStreamFormat; child: ChildProcess;
  modelCatalog: ModelCatalogSnapshot | undefined; cleanupStagedFiles: () => Promise<void>;
  writtenMcpJsonPath: string | undefined; mcpBridge: McpBridgeDelivery | null; httpMcp: boolean;
  newMessageId: () => string;
  scratchSession?: boolean | undefined;
  childEnv?: NodeJS.ProcessEnv | undefined;
  /** See `WireChildLifecycleContext.nativeDeleteReady`. */
  nativeDeleteReady?: (() => boolean) | undefined;
  resolveBridgeProbeEntry: () => Parameters<typeof wireChildLifecycle>[0]['bridgeProbeEntry'];
}, _options = {}): StdinCloseHandle | null {
  const formatForStdin = { streamFormat };
  const stdinHandle = isStdinDrivenFormat(formatForStdin)
    ? wireChildLifecycle({
        ...driverLifecycleDeps({ scope, cleanupStagedFiles }),
        continuation: scope.options.continuation,
        ...runInputOptions({ scope, input, def, mcpBridge, httpMcp, modelCatalog }),
        runId: input.runId,
        warm, scratchSession, childEnv, nativeDeleteReady,
        def,
        streamFormat: formatForStdin.streamFormat,
        child,
        streams: scope.agentRuntime.streams,
        strategies: scope.agentRuntime.strategies,
        bufferedStdoutMaxBytes: scope.bufferedStdoutMaxBytes,
        expectsJiniBridge: writtenMcpJsonPath !== undefined || httpMcp === true,
        bridgeProbeEntry: resolveBridgeProbeEntry(),
        probeMcpBridge: scope.options.probeMcpBridge ?? (({ entry }) => probeMcpBridge({ entry, spawn: scope.runtime.spawn, hostEnv: scope.hostEnv }, {
          ...bridgeProbeOptions(scope.lifecycle, input.runId), processRecorder: scope.options.processRecorder,
        })),
      })
    : null;

  // Registered with the lifecycle wiring above, before the spawn-confirmation await, so a child
  // that closes immediately never leaves a stale entry behind.
  const runId = input.runId;
  scope.liveRunInputs.set(runId, stdinHandle ? stdinHandle.sendUserMessage : async ({ text, id = newMessageId(), attachmentIds }, { imageContents } = {}) => {
    return scope.liveRunRelays.get(runId)?.enqueue({ id, text, hasAttachments: (attachmentIds?.length ?? 0) > 0 || (imageContents?.length ?? 0) > 0 }) ?? 'unsupported';
  });
  if (!warm) child.once('close', () => { scope.liveRunInputs.delete(runId); scope.liveRunRelays.delete(runId); });
  return stdinHandle;
}

/** The port adapter for this run, when the CLI was told to ask before the person's own tools. */
function personalPermission({ scope, input, servers }: { scope: ExecutorScope; input: AgentExecutorRunInput; servers: StagedLaunch['personalServers'] }) {
  const binding = personalToolBinding({ scope, input });
  if (!binding || !servers) return {};
  const chat = liveChatOf(input) ?? turnChat({ input, multiPrincipal: scope.options.liveChats?.multiPrincipal === true });
  return { personalToolPermission: acpPersonalToolPermission({ servers, binding,
    turn: { chatId: chat.chatId, principalId: chat.principalId, turnId: input.runId } }) };
}

/** What a prompt-owning driver sends: only an `'unsupported'` def changes, losing the paths and
 * gaining the note that says so. `'prompt-path'` paths are never appended on these drivers. */
function driverImageDelivery({ input, def, text }: { input: AgentExecutorRunInput; def: RuntimeAgentDef; text: string }) {
  const unsupported = def.imageDelivery === 'unsupported';
  const { prompt } = applyImagePromptDelivery({ imageDelivery: unsupported ? 'unsupported' : undefined,
    prompt: text, imagePaths: input.imagePaths, extraAllowedDirs: undefined });
  return { prompt, imagePaths: unsupported ? [] : input.imagePaths ?? [] };
}

function liveParent(scope: ExecutorScope) {
  /* A failed recorder must not interrupt a turn. */
  return readTrackerValue({ read: () => {
    const traceparent = scope.options.processRecorder?.activeTraceparent?.();
    return traceparent && traceIdsFromTraceparent({ traceparent }) ? { traceparent } : {};
  } }) ?? {};
}

async function dispatchAcpPrompt({ live, scope, input, def, child, modelCatalog, cleanupStagedFiles, releaseStagedResources, mcpBridge, overlayDelivery, personalServers, nativeDeleteReady }: { scope: ExecutorScope;
  personalServers?: StagedLaunch['personalServers'];
  nativeDeleteReady?: () => boolean;
  live?: import('./live-chat/session.js').LiveTurn['rpc'];
  input: AgentExecutorRunInput; def: RuntimeAgentDef; child: ChildProcess; modelCatalog: ModelCatalogSnapshot | undefined;
  cleanupStagedFiles: () => Promise<void>; releaseStagedResources: () => Promise<void>;
  mcpBridge: McpBridgeDelivery | null; overlayDelivery: SystemPromptOverlayDelivery;
}, _options = {}) {
  const delivery = driverImageDelivery({ input, def, text: input.prompt });
  await runAcpDispatch({ input: {
      live,
      ...(nativeDeleteReady ? { nativeDeleteReady } : {}),
      runId: input.runId,
      agentId: def.id,
      child,
  // `overlayDelivery.promptPrefix` applied to `input.prompt`, NOT `overlayDelivery.prompt`:
  // this call site deliberately sends the raw input prompt rather than the image-delivery
  // rewrite (see `resolveImageDeliveryAndArgvBudget`'s call site above — an ACP def delivers
  // images natively and must never also get `'prompt-path'`'s appended paths), and the prefix
  // is the part of the overlay decision that applies to either prompt. Defs that deliver the
  // overlay separately, such as reasonix via env var, leave the prefix empty.
  // `delivery` differs from the raw prompt only for a def that cannot receive images.
      prompt: `${overlayDelivery.promptPrefix}${delivery.prompt}`,
      cwd: input.cwd,
      permissionMode: input.permissionMode,
      cliParity: input.cliParity,
      model: input.model,
      effort: input.reasoning,
      resumeSessionId: input.resumeSessionId, resumesViaAcpLoad: def.resumesSessionViaAcpLoad === true,
      coldStartContext: input.coldStartContext?.trim()
        ? `${overlayDelivery.promptPrefix}${driverImageDelivery({ input, def, text: input.coldStartContext }).prompt}` : undefined,
      ...(modelCatalog ? { modelCatalog } : {}),
      imagePaths: delivery.imagePaths,
      envFormat: def.acpMcpEnvFormat,
      mcpBridge,
    }, deps: {
      ...driverLifecycleDeps({ scope, cleanupStagedFiles }),
      attachAcpSession: (required, optional) => scope.agentRuntime.sessions.attachAcp(required,
        optional?.live ? { ...optional, live: { ...optional.live, ...liveParent(scope) } } : optional),
      shouldWarnUnsupportedModel: sessionId => scope.shouldWarnAcpModelControl(def.id, sessionId),
      shouldWarnMcpServer: (sessionId, name, unavailable) => scope.shouldWarnAcpMcpServer({
        agentId: def.id, sessionId, name, unavailable,
      }),
      ...(canRegisterRunMessageRelay({ scope, def, mcpBridge, httpMcp: false }) ? { registerMessageRelay: (relay: RunMessageRelay) => scope.liveRunRelays.set(input.runId, relay) } : {}),
      onPermissionRequest: scope.options.acpPermissionHandler,
      ...personalPermission({ scope, input, servers: personalServers }),
      releaseStagedResources,
      failBeforeSpawn: scope.failBeforeSpawn,
    } }
  );
}

async function dispatchPiPrompt({ live, scope, input, def, child, modelCatalog, cleanupStagedFiles, releaseStagedResources, overlayDelivery }: { scope: ExecutorScope;
  live?: import('./live-chat/session.js').LiveTurn['rpc'];
  input: AgentExecutorRunInput; def: RuntimeAgentDef; child: ChildProcess; modelCatalog: ModelCatalogSnapshot | undefined;
  cleanupStagedFiles: () => Promise<void>; releaseStagedResources: () => Promise<void>;
  overlayDelivery: SystemPromptOverlayDelivery;
}, _options = {}) {
  const delivery = driverImageDelivery({ input, def, text: input.prompt });
  await runPiRpcDispatch({ input: {
      live,
      runId: input.runId,
      agentId: def.id,
      child,
      // Same reasoning as the ACP call site above. `pi` declares an `'append-flag'` strategy,
      // so its prefix is `''` and this stays byte-identical to the raw prompt — the overlay
      // rides `--append-system-prompt` instead, exactly once.
      prompt: `${overlayDelivery.promptPrefix}${delivery.prompt}`,
      cwd: input.cwd,
      model: input.model,
      ...(modelCatalog ? { modelCatalog } : {}),
      imagePaths: delivery.imagePaths,
      uploadRoot: input.uploadRoot,
    }, deps: {
      ...driverLifecycleDeps({ scope, cleanupStagedFiles }),
      attachPiRpcSession: (required, optional) => scope.agentRuntime.sessions.attachPiRpc(required, optional),
      releaseStagedResources,
      failBeforeSpawn: scope.failBeforeSpawn,
    } }
  );
}

function dispatchStdinPrompt({ input, def, child, overlayDelivery, imageDelivery, stdinHandle }: {
  input: AgentExecutorRunInput; def: RuntimeAgentDef; child: ChildProcess; overlayDelivery: SystemPromptOverlayDelivery;
  imageDelivery: ImagePromptDelivery; stdinHandle: StdinCloseHandle | null;
}, _options = {}) {
  // The overlay reaches stdin only for a def that declares stdin as its prompt transport. The
  // four `plain`-format defs that use argv (three) or a staged file (one) still write to and
  // close stdin here,
  // because this driver always spawns with `stdio: ['pipe','pipe','pipe']` and their CLIs need
  // the EOF — but their prompt already carried the overlay through argv or the staged file, so
  // sending the overlaid text here too would deliver it twice. This is the one place the
  // resolver's own `''`-prefix rule is not sufficient on its own: those four defs are on the
  // fallback strategy, so their prefix is genuinely non-empty; what makes stdin the wrong
  // channel for them is the def's declared transport, not the strategy.
  const stdinPrompt = def.promptViaStdin === true ? overlayDelivery.prompt : imageDelivery.prompt;
  if (input.imageContents !== undefined) stdinHandle!.imageContents = input.imageContents;
  writePromptToStdin({ def, child, prompt: stdinPrompt, handle: stdinHandle! });
}

/** Hand the prompt to the spawned child over its stream format's own channel. */
export async function dispatchPrompt({ live, scope, streamFormat, input, def, child, modelCatalog, cleanupStagedFiles, releaseStagedResources, mcpBridge, overlayDelivery, imageDelivery, stdinHandle, liveTurn, personalServers, nativeDeleteReady }: { scope: ExecutorScope;
  personalServers?: StagedLaunch['personalServers'];
  /** A one-run hook's readiness, when its absence must stop the run. */
  nativeDeleteReady?: () => boolean;
  live?: import('./live-chat/session.js').LiveTurn['rpc'];
  streamFormat: SupportedStreamFormat; input: AgentExecutorRunInput; def: RuntimeAgentDef; child: ChildProcess;
  modelCatalog: ModelCatalogSnapshot | undefined; cleanupStagedFiles: () => Promise<void>; releaseStagedResources: () => Promise<void>;
  mcpBridge: McpBridgeDelivery | null; overlayDelivery: SystemPromptOverlayDelivery;
  imageDelivery: ImagePromptDelivery; stdinHandle: StdinCloseHandle | null;
  liveTurn?: import('./live-chat/session.js').LiveTurn | undefined;
}, _options = {}): Promise<void> {
  // App-server owns stdin until the chat closes.
  if (liveTurn?.dispatch) {
    liveTurn.dispatch({ prompt: overlayDelivery.prompt, imagePaths: input.imagePaths ?? [] });
    stdinHandle?.recordSentBytes(overlayDelivery.prompt);
    return;
  }
  if (streamFormat === 'acp-json-rpc') {
    await dispatchAcpPrompt({ live, scope, input, def, child, modelCatalog, cleanupStagedFiles, releaseStagedResources, mcpBridge, overlayDelivery, personalServers,
      ...(nativeDeleteReady ? { nativeDeleteReady } : {}) }, {});
    return;
  }
  if (streamFormat === 'pi-rpc') {
    await dispatchPiPrompt({ live, scope, input, def, child, modelCatalog, cleanupStagedFiles, releaseStagedResources, overlayDelivery }, {});
    return;
  }
  dispatchStdinPrompt({ input, def, child, overlayDelivery, imageDelivery, stdinHandle }, {});
}
