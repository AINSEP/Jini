import { createAcpLiveSession, createOpenCodeAcpLiveSession, createPiLiveSession, createStdioLiveSession, reuseRpcLaunch } from './agent-protocol/live-process-session.js';
import { cliIsolationFor } from './cli-isolation.js';
import { debuglog } from 'node:util';
import { geminiToolCallReceipt } from './defs/gemini/tool-calls.js';
/** @file The vendor behaviour a runtime hands the daemon for one definition, as `AgentRuntimePort['strategies']`.
 * The daemon asks for it by definition and never names a CLI: a dialect or a delivery strategy the definition already
 * declares (`eventParser`, `externalMcpInjection`) selects the implementation here, in the one package that owns vendors. */
import type { McpBridgeMechanism, NativeCapabilities, RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { AtomicFileWriterPort, FileLockPort } from '@jini-ai/core/contracts/runtime';
import { ensureAntigravityMcpPermission, prepareAntigravityBridge } from './defs/antigravity/permissions.js';
import { buildCodexMcpDelivery } from './defs/codex/mcp-delivery.js';
import { CODEX_HOME_ENV, codexTurnsOffPersonalConfig, stageCodexHome, withStagedCodexHome } from './defs/codex/home-staging.js';
import { CLAUDE_CONFIG_DIR_ENV, stageClaudeConfigDir } from './defs/claude/config-dir.js';
import { launchCodexAppServer } from './defs/codex/live-launch.js';
import { createCodexLiveSession } from './defs/codex/live-chat-session.js';
import { warmClaudeLaunch } from './defs/claude/warm-launch.js';
import { createClaudeLiveSession } from './defs/claude/live-chat-session.js';
import { claudeFilesystemAdapter } from './defs/claude/filesystem.js';
import { prepareClaudeHttpMcpConfig, prepareClaudePersonalMcpConfig, readClaudePersonalMcp } from './defs/claude/mcp-config.js';
import { buildClaudeMcpDelivery, writeMcpJsonForRun } from './defs/claude/mcp-delivery.js';
import { prepareClaudeSubagentStartSettings } from './defs/claude/subagent-start.js';
import { AMR_OPENCODE_BIN_ENV } from './defs/amr/executable-env.js';
import { createOpenCodeDeleteHook } from './defs/opencode/delete-hook.js';
import { OPENCODE_CONFIG_ENV } from './defs/opencode/constants.js';
import { openCodeToolCallReceipt } from './defs/opencode/tool-calls.js';
import { MIMO_CONFIG_ENV } from './defs/mimo/constants.js';
import { mergeEnvContentInstructions, mergeEnvContentMcpConfig, withOpenCodeHttpMcp } from './defs/opencode/mcp-config.js';
import { limitOpenCodeCapabilities } from './defs/opencode/capability-limits.js';
import { openCodePersonalApproval } from './defs/opencode/personal-approval.js';

/** Structurally the daemon port's `AgentRuntimeStrategies['mcpBridge']`; the host checks the binding against that port. */
type McpBridgeSlot = { prepare(required: { delivery: { readonly kind: string } | null; serverName: string; fileLock: FileLockPort; writer: AtomicFileWriterPort }): Promise<void> };

/** Structurally the daemon port's `AgentRuntimeStrategies['mcpHome']`; the host checks the binding against that port. */
type McpHomeSlot = {
  readonly envVar: string;
  readonly deliveryKind: 'codex-toml';
  buildDelivery<E>(required: { serverEntry: E }): { readonly kind: 'codex-toml'; readonly serverEntry: E };
  withStagedHome(required: { env: NodeJS.ProcessEnv; homeDir: string }): NodeJS.ProcessEnv;
  turnsOffPersonalConfig(required: { nativeToolAccess?: boolean | undefined; nativeCapabilities?: Partial<NativeCapabilities> }): boolean;
  stage: typeof stageCodexHome;
  stageWithoutBridge?: typeof stageCodexHome;
};

type EnvContentSlot = { mergeMcp: typeof mergeEnvContentMcpConfig };
type InstructionsDocumentSlot = { merge: typeof mergeEnvContentInstructions };

/** Structurally the daemon port's `AgentRuntimeStrategies['filesystem' | 'configDir' | 'mcpConfigFile' | 'subagentStart']`; the host checks each binding against that port. */
type FilesystemSlot = { prepare?: typeof claudeFilesystemAdapter.prepare; unsupported?: typeof claudeFilesystemAdapter.unsupported; supported: typeof claudeFilesystemAdapter.supported };
type ConfigDirSlot = { readonly envKey: string; stage: (required: { runId: string; hostEnv: NodeJS.ProcessEnv }, optional?: { seams?: NonNullable<Parameters<typeof stageClaudeConfigDir>[1]>['seams'] }) => ReturnType<typeof stageClaudeConfigDir> };
type McpConfigFileSlot = {
  build: typeof buildClaudeMcpDelivery;
  write: typeof writeMcpJsonForRun;
  prepareHttp: typeof prepareClaudeHttpMcpConfig;
  personal?: { read: typeof readClaudePersonalMcp; stage: typeof prepareClaudePersonalMcpConfig };
};
type SubagentStartSlot = { prepare: typeof prepareClaudeSubagentStartSettings };

type ToolCallReceipt = (required: { event: Record<string, unknown> }) => Record<string, unknown>;

/** Keyed by the stream dialect (`RuntimeAgentDef.eventParser`) that `json-event-stream.ts` already dispatches on. A
 * dialect is not a CLI: any definition declaring it gets the receipt. */
const RECEIPT_BY_DIALECT: ReadonlyMap<string, ToolCallReceipt> = new Map([
  ['legacy-google-stream-json', geminiToolCallReceipt],
  ['opencode', openCodeToolCallReceipt],
]);

const codexTiming = debuglog('jini-codex');
const CODEX_FIRST_EVENT_TIMING = Object.freeze({
  get enabled() { return codexTiming.enabled; },
  report({ runId, elapsedMs }: { runId: string; elapsedMs: number }) {
    codexTiming('runId=%s spawnToFirstEventMs=%d', runId, elapsedMs);
  },
});

/** Keyed by definition id: the bridge preparation writes the one CLI's own settings file, so a shared
 * declared strategy (`env-passthrough`) is not enough to select it. */
const MCP_BRIDGE_BY_ID: ReadonlyMap<string, McpBridgeSlot> = new Map([
  ['antigravity', { prepare: (required) => prepareAntigravityBridge(required, { ensurePermission: ensureAntigravityMcpPermission }) }],
]);

/** Keyed by the declared `externalMcpInjection` strategy, as the delivery already is: the strategy names the staged-home mechanism. */
const MCP_HOME_BY_STRATEGY: ReadonlyMap<string, McpHomeSlot> = new Map([
  ['codex-toml', {
    envVar: CODEX_HOME_ENV,
    deliveryKind: 'codex-toml',
    buildDelivery: buildCodexMcpDelivery,
    withStagedHome: ({ env, homeDir }) => withStagedCodexHome({ env, codexHomeDir: homeDir }),
    turnsOffPersonalConfig: codexTurnsOffPersonalConfig,
    stage: stageCodexHome,
  }],
]);

/** Each delivery declaration owns its environment variable and merge handler together. */
/** `'opencode-env-content'` / `'mimo-env-content'` (opencode, mimo): one spawn-env variable carrying the serialised config. */
const ENV_CONTENT_BY_STRATEGY: ReadonlyMap<string, { envContentVar: string; envContent: EnvContentSlot }> = new Map([
  ['opencode-env-content', { envContentVar: OPENCODE_CONFIG_ENV, envContent: { mergeMcp: mergeEnvContentMcpConfig } }],
  ['mimo-env-content', { envContentVar: MIMO_CONFIG_ENV, envContent: { mergeMcp: mergeEnvContentMcpConfig } }],
]);

/** Keyed by the declared system-prompt delivery strategy: it is a def's own declaration, independent of how its MCP bridge is delivered. */
const INSTRUCTIONS_DOCUMENT_BY_STRATEGY: ReadonlyMap<string, InstructionsDocumentSlot> = new Map([
  ['config-instructions-file', { merge: mergeEnvContentInstructions }],
]);

/** Keyed by definition id: the HTTP endpoint rides the inline document only for the CLIs that read it from there, so the
 * shared delivery strategy (also declared by the Mimo definition, which does not take it) is not enough to select it. */
const HTTP_MCP_ENV_BY_ID: ReadonlyMap<string, typeof withOpenCodeHttpMcp> = new Map([
  ['opencode', withOpenCodeHttpMcp],
  ['opencode-acp', withOpenCodeHttpMcp],
]);

/** OpenCode asks only over ACP, and only where a rule says so; this adds the rules for the person's own servers. */
const PERSONAL_APPROVAL_BY_ID: ReadonlyMap<string, typeof openCodePersonalApproval> = new Map([
  ['opencode', openCodePersonalApproval],
  ['opencode-acp', openCodePersonalApproval],
]);

/** Each of these starts with a switch off and no private config home; this turns off what the CLI allows. */
const CAPABILITY_LIMITS_BY_ID: ReadonlyMap<string, typeof limitOpenCodeCapabilities> = new Map([
  ['opencode', limitOpenCodeCapabilities],
  ['opencode-acp', limitOpenCodeCapabilities],
]);

/** Claude's folder-limit policy applies to every definition whose probe reports support; its temp and degrade steps are Claude's own. */
const FILESYSTEM_BY_ID: ReadonlyMap<string, FilesystemSlot> = new Map([['claude', claudeFilesystemAdapter]]);
const SHARED_FILESYSTEM_SLOT: FilesystemSlot = { supported: claudeFilesystemAdapter.supported };

/** Keyed by definition id, not by the shared `claude-mcp-json` delivery: isolating the operator's own config is the real CLI's concern, not `codebuddy`'s. */
const CONFIG_DIR_BY_ID: ReadonlyMap<string, ConfigDirSlot> = new Map([['claude', { envKey: CLAUDE_CONFIG_DIR_ENV, stage: stageClaudeConfigDir }]]);
/** Keyed by the declared `subagentStartHook`: a definition that says its CLI fires a SubagentStart hook gets the settings that register one. */
const SUBAGENT_START: SubagentStartSlot = { prepare: prepareClaudeSubagentStartSettings };

const CLAUDE_MCP_CONFIG_FILE: McpConfigFileSlot = { build: buildClaudeMcpDelivery, write: writeMcpJsonForRun, prepareHttp: prepareClaudeHttpMcpConfig };
const CLAUDE_PERSONAL_MCP_CONFIG_FILE: McpConfigFileSlot = {
  ...CLAUDE_MCP_CONFIG_FILE,
  personal: { read: readClaudePersonalMcp, stage: prepareClaudePersonalMcpConfig },
};

/** Keyed by the declared `externalMcpInjection` strategy, which `codebuddy` shares with `claude`. */
const MCP_CONFIG_FILE_BY_STRATEGY: ReadonlyMap<string, McpConfigFileSlot> = new Map([
  ['claude-mcp-json', CLAUDE_MCP_CONFIG_FILE],
]);

const MCP_BRIDGE_MECHANISM_BY_STRATEGY: Record<Exclude<RuntimeAgentDef['externalMcpInjection'], undefined | 'external-driver'>, McpBridgeMechanism> = {
  'claude-mcp-json': 'config-file',
  'acp-merge': 'acp-merge',
  'opencode-env-content': 'env-content',
  'mimo-env-content': 'env-content',
  'codex-toml': 'staged-home',
  'env-passthrough': 'env-passthrough',
};

/** Env names the launcher must copy from the host env besides the runtime state's own (`launch.hostEnvNames`).
 * `CLAUDE_CONFIG_DIR` is not in the child baseline env, but the staging step reads the operator's real value from the host env. */
export const RUNTIME_STRATEGY_HOST_ENV_NAMES: readonly string[] = [AMR_OPENCODE_BIN_ENV, CLAUDE_CONFIG_DIR_ENV, CODEX_HOME_ENV, 'GEMINI_CLI_HOME', 'XDG_DATA_HOME', 'PI_CODING_AGENT_DIR', 'QODER_CONFIG_DIR', 'REASONIX_HOME'];

type StrategyDef = Pick<RuntimeAgentDef, 'id' | 'eventParser' | 'externalMcpInjection' | 'systemPromptDelivery' | 'subagentStartHook' | 'liveChat' | 'localAccessProtection'> & Partial<Pick<RuntimeAgentDef, 'streamFormat'>>;

/** The slots the declared `externalMcpInjection` strategy selects: how the MCP bridge reaches the CLI (an env-carried document, or a staged home). */
function mcpStrategySlots({ def }: { def: StrategyDef }, _optional: Record<string, never> = {}) {
  const strategy = def.externalMcpInjection;
  if (strategy === undefined || strategy === 'external-driver') return {};

  const mcpBridgeMechanism = Object.hasOwn(MCP_BRIDGE_MECHANISM_BY_STRATEGY, strategy)
    ? MCP_BRIDGE_MECHANISM_BY_STRATEGY[strategy] : undefined;
  const envContent = ENV_CONTENT_BY_STRATEGY.get(strategy);
  const mcpHome = MCP_HOME_BY_STRATEGY.get(strategy);
  return {
    ...(mcpBridgeMechanism === undefined ? {} : { mcpBridgeMechanism }),
    ...(envContent ? { mcpDelivery: { envContentVar: envContent.envContentVar }, envContent: envContent.envContent } : {}),
    ...(mcpHome ? { mcpHome } : {}),
  };
}

/** The slots a definition's own declarations select (dialect, MCP delivery strategy, system-prompt strategy). */
function declaredSlots({ def }: { def: StrategyDef }, _optional: Record<string, never> = {}) {
  const toolCallReceipt = def.eventParser === undefined ? undefined : RECEIPT_BY_DIALECT.get(def.eventParser);
  // Match the parser dialect because multiple definitions can share the same wire format.
  const firstEventTiming = def.eventParser === 'codex' ? CODEX_FIRST_EVENT_TIMING : undefined;
  const instructionsDocument = def.systemPromptDelivery === undefined ? undefined : INSTRUCTIONS_DOCUMENT_BY_STRATEGY.get(def.systemPromptDelivery.strategy);
  return {
    ...(toolCallReceipt ? { toolCallReceipt } : {}),
    ...(firstEventTiming ? { firstEventTiming } : {}),
    ...mcpStrategySlots({ def }),
    ...(instructionsDocument ? { instructionsDocument } : {}),
  };
}

/** The external-MCP config file a definition reads, if its injection strategy names one. */
function mcpConfigFileForDef({ def }: { def: StrategyDef }) {
  const shared = def.externalMcpInjection === undefined ? undefined : MCP_CONFIG_FILE_BY_STRATEGY.get(def.externalMcpInjection);
  // A shared config-file format does not mean other CLIs may read the operator's Claude profile.
  return def.id === 'claude' && shared === CLAUDE_MCP_CONFIG_FILE ? CLAUDE_PERSONAL_MCP_CONFIG_FILE : shared;
}

// Keep the wire predicate stable across bindings whose only difference is an unrelated session store.
function acceptsLiveChatWire({ format, prompt }: { format: string; prompt: string | undefined }): boolean {
  return format === 'claude-stream-json' && prompt === 'stream-json';
}

/** The live-chat launch slot (and its one-release `warmClaudeLaunch` alias) for a stream-json live transport. */
const CLAUDE_LIVE_CHAT = {
  // Only definitions declaring this wire protocol can complete the owner-turn permission handshake.
  liveChatLaunch: warmClaudeLaunch,
  warmClaudeLaunch,
  liveChatWire: {
    accepts: acceptsLiveChatWire,
    createSession: createClaudeLiveSession,
    personalToolApproval: 'supported' as const,
    nativeDeleteApproval: 'supported' as const,
  },
};

function prepareStdioStreamLaunch({ argv, mcpPath }: Parameters<typeof warmClaudeLaunch>[0]) {
  // These CLIs cannot replace the run-scoped MCP configuration on a running process.
  if (mcpPath) return undefined;
  const launch = reuseRpcLaunch({ argv });
  const sessionArg = launch.comparable.findIndex(arg => arg === '--resume' || arg === '--session-id');
  // Session identity is compared separately so a resume arg does not force a restart.
  if (sessionArg >= 0) launch.comparable.splice(sessionArg, 2);
  return launch;
}

type LiveChatSlots = {
  liveChatLaunch: typeof warmClaudeLaunch;
  warmClaudeLaunch?: typeof warmClaudeLaunch;
  liveChatWire: { accepts: typeof acceptsLiveChatWire; createSession: typeof createClaudeLiveSession; personalToolApproval?: 'supported'; nativeDeleteApproval?: 'supported' | 'live-only'; hostToolsInEnvironment?: boolean };
};

type LiveChatTransport = NonNullable<RuntimeAgentDef['liveChat']>['transport'];
const LIVE_CHAT_BY_TRANSPORT: ReadonlyMap<LiveChatTransport, LiveChatSlots> = new Map<LiveChatTransport, LiveChatSlots>([
  ['claude-stream-json', CLAUDE_LIVE_CHAT],
  ['stdio-stream-json', {
    liveChatLaunch: prepareStdioStreamLaunch,
    liveChatWire: { accepts: ({ format }) => format === 'claude-stream-json', createSession: createStdioLiveSession },
  }],
  ['acp', {
    liveChatLaunch: reuseRpcLaunch,
    liveChatWire: { accepts: ({ format }) => format === 'acp-json-rpc', createSession: createAcpLiveSession },
  }],
  ['pi-rpc', {
    liveChatLaunch: reuseRpcLaunch,
    liveChatWire: { accepts: ({ format }) => format === 'pi-rpc', createSession: createPiLiveSession },
  }],
]);

function supportsOpenCodeDeleteHook(id: string | undefined): boolean {
  return id === 'opencode' || id === 'opencode-acp';
}

function acpLiveWire(def: StrategyDef, wire: LiveChatSlots['liveChatWire']): LiveChatSlots['liveChatWire'] {
  if (supportsOpenCodeDeleteHook(def.id)) {
    // Its HTTP and stdio MCP servers both arrive in the inline configuration variable.
    return { ...wire, createSession: createOpenCodeAcpLiveSession, nativeDeleteApproval: 'live-only', hostToolsInEnvironment: true };
  }
  return wire;
}

function liveChatSlots({ def }: { def: StrategyDef }): Partial<LiveChatSlots> {
  // Definitions without a process transport keep the normal per-turn launch.
  if (!def.liveChat) return {};
  const slots = LIVE_CHAT_BY_TRANSPORT.get(def.liveChat.transport);
  const { acpArgs } = def.liveChat;
  // Some CLIs retain their existing one-shot protocol but launch a different mode for live turns.
  if (slots && acpArgs && def.liveChat.transport === 'acp') return {
    liveChatLaunch: ({ argv }) => reuseRpcLaunch({ argv: acpArgs(argv) }),
    liveChatWire: acpLiveWire(def, { ...slots.liveChatWire, accepts: ({ format }) => format === (def.streamFormat ?? 'plain') }),
  };
  const { streamInputFlag } = def.liveChat;
  // The one-shot form keeps its plain stdin behavior.
  if (slots && streamInputFlag) return {
    ...slots,
    liveChatLaunch: input => slots.liveChatLaunch({ ...input, argv: [...input.argv, streamInputFlag] }),
  };
  return slots && def.liveChat.transport === 'acp' ? { ...slots, liveChatWire: acpLiveWire(def, slots.liveChatWire) } : slots ?? {};
}

/** The claude-shaped staging slots a definition is bound to; each key is present only when bound. */
function stagingSlotsForDef({ def }: { def: StrategyDef }, _optional: Record<string, never> = {}) {
  const configDir = CONFIG_DIR_BY_ID.get(def.id);
  const subagentStart = def.subagentStartHook === true ? SUBAGENT_START : undefined;
  const mcpConfigFile = mcpConfigFileForDef({ def });
  return {
    ...(def.liveChat?.transport === 'codex-app-server' ? {
      liveChatLaunch: launchCodexAppServer,
      liveChatWire: { launchStaging: 'run-home' as const, accepts: ({ format }: { format: string }) => format === 'json-event-stream', createSession: createCodexLiveSession, personalToolApproval: 'supported' as const, nativeDeleteApproval: 'supported' as const },
    } : {}),
    ...liveChatSlots({ def }),
    ...(configDir ? { configDir } : {}),
    ...(subagentStart ? { subagentStart } : {}),
    ...(mcpConfigFile ? { mcpConfigFile } : {}),
  };
}

/** The slots bound to one CLI by definition id, where a shared declared strategy is not enough to select them.
 * Except the shared folder-limit policy, which is bound for every definition (see `SHARED_FILESYSTEM_SLOT`). */
function idSlots({ def }: { def: Pick<RuntimeAgentDef, 'id'> }, _optional: Record<string, never> = {}) {
  const mcpBridge = MCP_BRIDGE_BY_ID.get(def.id);
  const httpMcpEnv = HTTP_MCP_ENV_BY_ID.get(def.id);
  const personalApproval = PERSONAL_APPROVAL_BY_ID.get(def.id);
  const capabilityLimits = CAPABILITY_LIMITS_BY_ID.get(def.id);
  const nativeDeleteProcess = supportsOpenCodeDeleteHook(def.id) ? createOpenCodeDeleteHook : undefined;
  return { filesystem: FILESYSTEM_BY_ID.get(def.id) ?? SHARED_FILESYSTEM_SLOT, ...(mcpBridge ? { mcpBridge } : {}), ...(httpMcpEnv ? { httpMcpEnv } : {}),
    ...(nativeDeleteProcess ? { nativeDeleteProcess } : {}),
    ...(capabilityLimits ? { capabilityLimits } : {}),
    ...(personalApproval ? { personalApproval } : {}) };
}

/** Strategies for one definition. O(1): a handful of map lookups. A definition that declares nothing gets `{}`
 * (plus the shared folder-limit policy, see `idSlots`). */
export function strategiesForDef({ def }: { def: StrategyDef }, _optional: Record<string, never> = {}) {
  const { localAccessProtection } = def;
  return {
    ...(def.id ? { cliIsolation: cliIsolationFor(def.id) } : {}),
    ...declaredSlots({ def }),
    ...stagingSlotsForDef({ def }),
    ...idSlots({ def }),
    // OpenCode's launch argument is a request. Only its assistant metadata establishes the first observed model.
    // Tool identity on that stream requires correlation evidence.
    ...(def.id === 'opencode' ? { reportedModelOnly: true, catalogNamesRequireEvidence: true } : {}),
    // These two JSON dialects have an explicit normal-completion frame.
    ...(def.id === 'opencode' || def.eventParser === 'codex' ? { expectsTerminalFrame: true } : {}),
    // A shared filesystem hook does not attest to protection for explicit local access.
    ...(localAccessProtection === undefined ? {} : { localAccessProtection }),
  };
}
