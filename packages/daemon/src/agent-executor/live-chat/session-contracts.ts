import type { AgentExecutorRunInput } from '../contracts.js';
import type { CommandInvocation } from '@jini-ai/core/contracts/runtime';
import type { LiveChatIdentity } from './identity.js';
import type { ResolvedLiveChats } from './options.js';

export type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';
import type { Frame, RuntimeLiveSession, RuntimeLiveSessionFactory, RuntimeLiveSessionPorts } from '@jini-ai/core/contracts/agents/live-chat-session';

import type { LivePlatform } from './wire.js';
export type { BoundLiveTurn, LiveTurn, LiveChatWire } from './wire.js';
export type LiveWirePorts = RuntimeLiveSessionPorts<LivePlatform>;
type LiveSessionFactory = RuntimeLiveSessionFactory<LivePlatform>;

/** What an adapter's launch resolution yields: the comparable policy and the command to spawn. */
export interface LiveLaunch {
  readonly key: string;
  /** The chat's stable peer address. */
  readonly name: string;
  readonly config: string;
  readonly invocation: CommandInvocation;
  readonly servers: Frame;
  readonly createSession?: LiveSessionFactory;
  readonly setOwner: (input: { active: boolean }) => void;
}

export type LiveBinding = Parameters<RuntimeLiveSession<LivePlatform>['bind']>[0] & { input: AgentExecutorRunInput; launch: LiveLaunch };
export type LiveSession = RuntimeLiveSession<LivePlatform>;

/** Everything a session gets from its registry. */
export interface LiveSessionPorts<Scope> {
  scope: Omit<Scope, 'startupTrace'>;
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
export interface LiveChatAdapter<Scope, Staged> {
  /** `refuse` is told in plain words why there is no live launch. */
  launch(input: { scope: Scope; staged: Staged; chat: LiveChatIdentity; refuse?: (cause: string) => void }): Promise<LiveLaunch | undefined>;
  createSession(ports: LiveSessionPorts<Scope>): LiveSession;
}
