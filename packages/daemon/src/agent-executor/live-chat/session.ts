import type { ChildProcess } from 'node:child_process';
import type { AgentExecutorRunInput } from '../contracts.js';
import type { ExecutorScope, StagedLaunch } from '../launch.js';
import type { LiveChatIdentity } from './identity.js';
import type { ResolvedLiveChats } from './options.js';
import type { LiveChatSlot } from './pool.js';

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

/** What an adapter's launch resolution yields: the comparable policy and the command to spawn. */
export interface LiveLaunch {
  readonly key: string;
  /** The chat's stable peer address. */
  readonly name: string;
  readonly config: string;
  readonly invocation: StagedLaunch['invocation'];
  readonly servers: Frame;
  readonly setOwner: (input: { active: boolean }) => void;
}

export type LiveBinding = { input: AgentExecutorRunInput; launch: LiveLaunch; staged: StagedLaunch };
export type BoundLiveTurn = { child: ChildProcess; turn: LiveTurn };

/** The registry's view of one chat's live process. Adapters implement it per transport. */
export interface LiveSession extends LiveChatSlot {
  readonly chat: LiveChatIdentity;
  active(): boolean;
  /** Resolves once no owner turn holds the process (or it stopped). */
  whenIdle(): Promise<void>;
  compatible(input: Pick<LiveBinding, 'launch' | 'input'>): boolean;
  start(input: { child: ChildProcess; runId: string; release(): void }): void;
  bind(input: LiveBinding): Promise<BoundLiveTurn | undefined>;
  stop(exited?: boolean): Promise<void>;
}

/** Everything a session gets from its registry. */
export interface LiveSessionPorts {
  scope: Omit<ExecutorScope, 'startupTrace'>;
  chat: LiveChatIdentity;
  address: string;
  config: string;
  setOwner: LiveLaunch['setOwner'];
  live: ResolvedLiveChats;
  /** Called once when the session is gone. `crashed` is true when the child exited on its own. */
  forget(input: { crashed: boolean }): void;
}

/** One live-chat transport: resolves a reusable launch and creates its session object. */
export interface LiveChatAdapter {
  launch(input: { scope: ExecutorScope; staged: StagedLaunch; chat: LiveChatIdentity }): Promise<LiveLaunch | undefined>;
  createSession(ports: LiveSessionPorts): LiveSession;
}
