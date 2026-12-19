import type { AgentExecutorRunInput } from '../contracts.js';
import type { ExecutorScope, StagedLaunch } from '../launch.js';
import type { LiveChatIdentity } from './identity.js';
import type { ResolvedLiveChats } from './options.js';

export type { BoundLiveTurn, Frame } from '@jini-ai/core/contracts/agents/live-chat-session';
import type { Frame, RuntimeLiveSession, RuntimeLiveSessionFactory } from '@jini-ai/core/contracts/agents/live-chat-session';

/** What an adapter's launch resolution yields: the comparable policy and the command to spawn. */
export interface LiveLaunch {
  readonly key: string;
  /** The chat's stable peer address. */
  readonly name: string;
  readonly config: string;
  readonly invocation: StagedLaunch['invocation'];
  readonly servers: Frame;
  readonly createSession?: RuntimeLiveSessionFactory;
  readonly setOwner: (input: { active: boolean }) => void;
}

export type LiveBinding = Parameters<RuntimeLiveSession['bind']>[0] & { input: AgentExecutorRunInput; launch: LiveLaunch };
export type LiveSession = RuntimeLiveSession;

/** Everything a session gets from its registry. */
export interface LiveSessionPorts {
  scope: Omit<ExecutorScope, 'startupTrace'>;
  chat: LiveChatIdentity;
  address: string;
  config: string;
  setOwner: LiveLaunch['setOwner'];
  createSession: RuntimeLiveSessionFactory | undefined;
  live: ResolvedLiveChats;
  /** Called once when the session is gone. `crashed` is true when the child exited on its own. */
  forget(input: { crashed: boolean }): void;
}

/** One live-chat transport: resolves a reusable launch and creates its session object. */
export interface LiveChatAdapter {
  launch(input: { scope: ExecutorScope; staged: StagedLaunch; chat: LiveChatIdentity }): Promise<LiveLaunch | undefined>;
  createSession(ports: LiveSessionPorts): LiveSession;
}
