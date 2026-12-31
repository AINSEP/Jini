import type { PersonalToolApprovalSupport, PersonalToolBinding } from '../../personal-tool-approval.js';
import type { LiveChatErrorCode, LiveChatLaunchError } from './live-chat-errors.js';

export type Frame = Record<string, unknown>;

/** Process, stderr, and signal types supplied by the platform binding. */
export interface LiveSessionPlatform {
  readonly child: unknown;
  readonly stderr: unknown;
  readonly signal: unknown;
}

/** Where a bound owner turn writes the child's output. Supplied by the run's lifecycle wiring. */
export type LiveTurnSink<Platform extends LiveSessionPlatform> = {
  stdout(line: string): void;
  stderr(chunk: Platform['stderr']): void;
  fail(message: string): void;
  finish(code: number | null, signal: Platform['signal'] | null): Promise<void>;
};

/** One owner turn bound to a live process. */
export interface LiveTurn<Platform extends LiveSessionPlatform> {
  /** Native RPC drivers finish on a protocol response instead of a child close. */
  rpc?: {
    readonly format: 'acp-json-rpc' | 'pi-rpc';
    readonly acpState: {
      resume?: { sessionId: string | null; durableSessionId: string | null; nextId: number; activeModel: string | null };
    };
    onExit(listener: (code: number | null, signal: Platform['signal'] | null) => Promise<void>): void;
    finish(settle: () => Promise<void>, sessionId?: string | null): void;
    nextRequestId(): number;
    cancel(interrupt: () => void): void;
    /** Observe native hook readiness at the final prompt boundary. */
    onPromptReady?(): void;
    /** When supplied, the native delete hook must be ready before a prompt is sent. */
    nativeDeleteReady?(): boolean;
  };
  readonly promptInputFormat?: 'stream-json';
  /** `supported` when this turn asks before the person's own tools act. Absent means it does not. */
  personalToolApproval?: PersonalToolApprovalSupport;
  ownerMessageId: string;
  sessionId: string | undefined;
  dispatch?(input: { prompt: string; imagePaths: readonly string[] }): void;
  attach(sink: LiveTurnSink<Platform>): void;
  complete(): void;
  peer(event: Frame): void;
  stop(): Promise<void>;
}

type StreamHandler = { feed(input: { chunk: string }): void; flush(): void };
export interface LiveSessionStreamBindings {
  claude(input: { onEvent(event: Frame): void }): StreamHandler;
}

export type BoundLiveTurn<Platform extends LiveSessionPlatform> = { child: Platform['child']; turn: LiveTurn<Platform> };

type Chat = { readonly workspaceId: string; readonly principalId: string; readonly chatId: string };
type NativePeerRecord = {
  readonly id: string;
  readonly chat: Chat;
  readonly address: string;
  readonly plane: 'native';
  readonly mode: 'gated';
  readonly messageId: string;
  readonly sender: string;
  readonly text: string;
  readonly status: 'received' | 'answered' | 'interrupted';
  readonly reply?: string;
  readonly ownerRunId: string;
  readonly at: number;
};

type ChildRun<Platform extends LiveSessionPlatform> = { child: Platform['child']; runId: string };
type Run = { runId: string };

export type LiveBinding = {
  input: { runId: string; cwd?: string | undefined; newSessionId?: string | null | undefined; resumeSessionId?: string | null | undefined };
  launch: { config: string; servers: Frame; invocation: { args: readonly string[] } };
  staged: { closeToolConnection: (() => Promise<void>) | undefined;
    home?: { path: string; retain(): () => Promise<void> };
    /** Set when the host wants a card before the person's own tools spend, post, send or delete. */
    personalTools?: PersonalToolBinding | undefined;
    nativeDeleteApproval?: import('./delete-approval.js').DeleteApprovalPort;
    /** The host resolved the owner's permission to proceed if delete approval is unavailable. */
    allowDeleteWithoutApproval?: boolean;
  };
};

/** Process and persistence effects delegated back to the daemon that owns them. */
export interface RuntimeLiveSessionPorts<Platform extends LiveSessionPlatform> {
  readonly streams: LiveSessionStreamBindings;
  readonly chat: Chat;
  readonly address: string;
  readonly config: string;
  readonly requiredServerName: string;
  readonly setOwner: (input: { active: boolean }) => void;
  readonly live: {
    readonly idleMs: number;
    readonly scheduler: { schedule(input: { delayMs: number; callback: () => void }): () => void };
    readonly pool: { touch(slot: RuntimeLiveSession<Platform>): void };
    readonly record: (record: NativePeerRecord) => Promise<void>;
    readonly revoke: ((input: Run) => void) | undefined;
  };
  readonly forget: (input: { crashed: boolean }) => void;
  /** Construct a host-recognized refusal even when its adapter resolves from a separate module graph. */
  readonly launchError: (message: string, code: LiveChatErrorCode) => LiveChatLaunchError;
  readonly warn: (input: { message: string }) => void;
  readonly observeChild: (input: ChildRun<Platform>) => () => void;
  readonly terminateChild: (input: ChildRun<Platform>) => Promise<void>;
  readonly clearRun: (input: Run) => void;
  readonly adoptScratch: (input: Run) => string | undefined;
  readonly cleanupScratch: (input: Run) => Promise<void>;
  readonly onCancelRequested: (input: Run & { listener: () => void }) => () => void;
  readonly reportUnavailableServer: (input: Run & { detail: string }) => Promise<void>;
  readonly scanControl: (input: { feed(line: string): void }) => {
    scanControlLines(chunk: string): void;
    flushControlTail(): void;
  };
}

/** The registry's view of one chat's live process. Adapters implement it per transport. */
export interface RuntimeLiveSession<Platform extends LiveSessionPlatform> {
  readonly chat: Chat;
  active(): boolean;
  idle(): boolean;
  /** Resolves once no owner turn holds the process (or it stopped). */
  whenIdle(): Promise<void>;
  compatible(input: Pick<LiveBinding, 'launch' | 'input'>): boolean;
  /** Stage effects for a new child, after the registry has decided this session will own it. */
  prepareEnvironment?(input: { env: Record<string, string | undefined>; staged: LiveBinding['staged'] }): Promise<Record<string, string | undefined> | undefined>;
  start(input: ChildRun<Platform> & { release(): void }): void;
  bind(input: LiveBinding): Promise<BoundLiveTurn<Platform> | undefined>;
  stop(exited?: boolean): Promise<void>;
}

export type RuntimeLiveSessionFactory<Platform extends LiveSessionPlatform> = (ports: RuntimeLiveSessionPorts<Platform>) => RuntimeLiveSession<Platform>;

/** A runtime-selected live session transport that can inspect the resolved launch format. */
export interface RuntimeLiveChatWire<Platform extends LiveSessionPlatform> {
  /** The CLI reads the host's MCP tools from its spawn environment, so a live launch needs no
   * private tool configuration file. */
  readonly hostToolsInEnvironment?: boolean;
  /** Use run-home staging and let the session rotate the next owner's staged configuration. */
  readonly launchStaging?: 'run-home';
  /** `supported` when its sessions ask before the person's own tools act, with no extra launch configuration. */
  readonly personalToolApproval?: PersonalToolApprovalSupport;
  // Live-only hooks follow the existing transport choice and do not require a live child.
  /** `supported` when its sessions hold a native delete until the person answers its card. */
  readonly nativeDeleteApproval?: 'supported' | 'live-only';
  readonly accepts: (input: { format: string; prompt: string | undefined }) => boolean;
  readonly createSession: RuntimeLiveSessionFactory<Platform>;
}
