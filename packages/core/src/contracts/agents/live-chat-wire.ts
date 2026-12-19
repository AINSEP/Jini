import type { ChildProcess } from 'node:child_process';
import type { LiveChatErrorCode, LiveChatLaunchError } from './live-chat-errors.js';

export type Frame = Record<string, unknown>;

/** Where a bound owner turn writes the child's output. Supplied by the run's lifecycle wiring. */
export type LiveTurnSink = {
  stdout(line: string): void;
  stderr(chunk: Buffer): void;
  fail(message: string): void;
  finish(code: number | null, signal: NodeJS.Signals | null): Promise<void>;
};

/** One owner turn bound to a live process. */
export interface LiveTurn {
  ownerMessageId: string;
  sessionId: string | undefined;
  attach(sink: LiveTurnSink): void;
  complete(): void;
  peer(event: Frame): void;
  stop(): Promise<void>;
}

type StreamHandler = { feed(input: { chunk: string }): void; flush(): void };
export interface LiveSessionStreamBindings {
  claude(input: { onEvent(event: Frame): void }): StreamHandler;
}

export type BoundLiveTurn = { child: ChildProcess; turn: LiveTurn };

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

type ChildRun = { child: ChildProcess; runId: string };
type Run = { runId: string };

export type LiveBinding = {
  input: { runId: string; newSessionId?: string | null | undefined; resumeSessionId?: string | null | undefined };
  launch: { config: string; servers: Frame };
  staged: { closeToolConnection: (() => Promise<void>) | undefined };
};

/** Process and persistence effects delegated back to the daemon that owns them. */
export interface RuntimeLiveSessionPorts {
  readonly streams: LiveSessionStreamBindings;
  readonly chat: Chat;
  readonly address: string;
  readonly config: string;
  readonly requiredServerName: string;
  readonly setOwner: (input: { active: boolean }) => void;
  readonly live: {
    readonly idleMs: number;
    readonly scheduler: { schedule(input: { delayMs: number; callback: () => void }): () => void };
    readonly pool: { touch(slot: RuntimeLiveSession): void };
    readonly record: (record: NativePeerRecord) => Promise<void>;
    readonly revoke: ((input: Run) => void) | undefined;
  };
  readonly forget: (input: { crashed: boolean }) => void;
  /** Construct a host-recognized refusal even when its adapter resolves from a separate module graph. */
  readonly launchError: (message: string, code: LiveChatErrorCode) => LiveChatLaunchError;
  readonly warn: (input: { message: string }) => void;
  readonly observeChild: (input: ChildRun) => () => void;
  readonly terminateChild: (input: ChildRun) => Promise<void>;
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
export interface RuntimeLiveSession {
  readonly chat: Chat;
  active(): boolean;
  idle(): boolean;
  /** Resolves once no owner turn holds the process (or it stopped). */
  whenIdle(): Promise<void>;
  compatible(input: Pick<LiveBinding, 'launch' | 'input'>): boolean;
  start(input: ChildRun & { release(): void }): void;
  bind(input: LiveBinding): Promise<BoundLiveTurn | undefined>;
  stop(exited?: boolean): Promise<void>;
}

export type RuntimeLiveSessionFactory = (ports: RuntimeLiveSessionPorts) => RuntimeLiveSession;

/** A runtime-selected live session transport that can inspect the resolved launch format. */
export interface RuntimeLiveChatWire {
  readonly accepts: (input: { format: string; prompt: string | undefined }) => boolean;
  readonly createSession: RuntimeLiveSessionFactory;
}
