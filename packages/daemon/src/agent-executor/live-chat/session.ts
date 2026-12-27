import type { ChildProcess } from 'node:child_process';
import type { AgentExecutorRunInput } from '../contracts.js';
import type { ExecutorScope, StagedLaunch } from '../launch.js';
import type { LiveChatIdentity } from './identity.js';
import type { ResolvedLiveChats } from './options.js';

export type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';
import type { BoundLiveTurn as RuntimeBoundLiveTurn, Frame, RuntimeLiveChatWire, RuntimeLiveSession, RuntimeLiveSessionFactory, RuntimeLiveSessionPorts } from '@jini-ai/core/contracts/agents/live-chat-session';

type LivePlatform = { child: ChildProcess; stderr: Buffer; signal: NodeJS.Signals };
export type BoundLiveTurn = RuntimeBoundLiveTurn<LivePlatform>;
export type LiveTurn = BoundLiveTurn['turn'];
export type LiveChatWire = RuntimeLiveChatWire<LivePlatform>;
export type LiveWirePorts = RuntimeLiveSessionPorts<LivePlatform>;
type LiveSessionFactory = RuntimeLiveSessionFactory<LivePlatform>;

/** What an adapter's launch resolution yields: the comparable policy and the command to spawn. */
export interface LiveLaunch {
  readonly key: string;
  /** The chat's stable peer address. */
  readonly name: string;
  readonly config: string;
  readonly invocation: StagedLaunch['invocation'];
  readonly servers: Frame;
  readonly createSession?: LiveSessionFactory;
  readonly setOwner: (input: { active: boolean }) => void;
}

export type LiveBinding = Parameters<RuntimeLiveSession<LivePlatform>['bind']>[0] & { input: AgentExecutorRunInput; launch: LiveLaunch };
export type LiveSession = RuntimeLiveSession<LivePlatform>;

/** Everything a session gets from its registry. */
export interface LiveSessionPorts {
  scope: Omit<ExecutorScope, 'startupTrace'>;
  chat: LiveChatIdentity;
  address: string;
  config: string;
  setOwner: LiveLaunch['setOwner'];
  createSession: LiveSessionFactory | undefined;
  live: ResolvedLiveChats;
  /** Called once when the session is gone. `crashed` is true when the child exited on its own. */
  forget(input: { crashed: boolean }): void;
}

/** One live-chat transport: resolves a reusable launch and creates its session object. */
export interface LiveChatAdapter {
  /** `refuse` is told in plain words why there is no live launch. */
  launch(input: { scope: ExecutorScope; staged: StagedLaunch; chat: LiveChatIdentity; refuse?: (cause: string) => void }): Promise<LiveLaunch | undefined>;
  createSession(ports: LiveSessionPorts): LiveSession;
}
