/**
 * @module single-turn
 * A run that keeps no chat process (no conversation id, Always on off, a hosted daemon, or a chat
 * process that could not take it) still has to ask before personal tool calls. It takes a live
 * session for its one turn, which stops when the turn ends. This happens only when the host passed
 * the approval port, and only on the transports that can put a card in front of a call.
 */
import { describeErrorForLog } from '@jini-ai/core';
import { resolveLiveChatCapability, type RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { AgentExecutorRunInput } from '../contracts.js';
import type { ExecutorScope, StagedLaunch } from '../launch.js';
import { cancellation, liveEnvironment, sessionBinding, type Spawn } from './binding.js';
import { launchFailureCause, watchLaunch } from './delete-card-cause.js';
import type { LiveChatIdentity } from './identity.js';
import type { ResolvedLiveChats } from './options.js';
import { holdScratchCleanup } from './scratch-hold.js';
import type { BoundLiveTurn, LiveChatAdapter as Adapter, LiveLaunch, LiveSession } from './session-contracts.js';

type LiveChatAdapter = Adapter<ExecutorScope, StagedLaunch>;

/** Whether a run of this definition takes a single-turn session when it gets no chat process. An ACP
 * CLI takes one only when the runtime knows how to make it ask. */
export function takesSingleTurn({ scope, def }: { scope: Pick<ExecutorScope, 'options' | 'agentRuntime'>; def: RuntimeAgentDef }): boolean {
  const { transport } = resolveLiveChatCapability({ def });
  const { liveChatWire, personalApproval } = scope.agentRuntime.strategies.for({ def });
  if (scope.options.nativeDeleteApproval && liveChatWire?.nativeDeleteApproval === 'supported') return true;
  if (!scope.options.personalToolApproval) return false;
  return liveChatWire?.personalToolApproval === 'supported' || (transport === 'acp' && !!personalApproval);
}

/**
 * Who a run without a live-chat identity asks for. A hosted daemon can not tell principals apart
 * here, so the run stands alone as one: nothing remembered for it can carry over to another person.
 */
export function turnChat({ input, multiPrincipal }: {
  input: Pick<AgentExecutorRunInput, 'runId' | 'cwd' | 'resumeSessionId' | 'newSessionId'>; multiPrincipal: boolean;
}): LiveChatIdentity {
  return { workspaceId: input.cwd, principalId: multiPrincipal ? `run:${input.runId}` : 'local-owner',
    chatId: input.resumeSessionId || input.newSessionId || input.runId };
}

type SingleTurn = { live: ResolvedLiveChats; adapter: LiveChatAdapter; chat: LiveChatIdentity; scope: ExecutorScope; staged: StagedLaunch; spawn: Spawn;
  refuse?: (cause: string) => void };

async function bindTurn(session: LiveSession, launch: LiveLaunch, { live, scope, staged, spawn }: SingleTurn) {
  const { input } = staged.prepared.admitted;
  const binding = sessionBinding({ scope, input, launch, staged });
  const env = await liveEnvironment(session, staged, binding);
  const { child, ready } = spawn(launch.invocation, env);
  session.start({ child, runId: input.runId, release: live.hold() });
  await ready;
  return session.bind(binding);
}

/** A cancel or a failed turn stops the session itself; a finished one is stopped here. */
function stopAfterTurn(scope: ExecutorScope, session: LiveSession) {
  void session.whenIdle().then(() => session.stop()).catch(error => {
    scope.logger.warn({ message: `PERSONAL_TOOL_APPROVAL_STOP_FAILED: The agent process for one answer did not stop cleanly (${describeErrorForLog({ err: error })}).` });
  });
}

/**
 * Start one turn's session. No prompt has been sent when this returns undefined, so the run can
 * still go one-shot; it then reports that it can not ask. Only a cancel fails the run.
 */
export async function startSingleTurn(turn: SingleTurn): Promise<BoundLiveTurn | undefined> {
  const { live, adapter, chat, scope, staged, refuse } = turn;
  const { input } = staged.prepared.admitted;
  // A name of its own, so peer mail addressed to the chat never reaches this passing process.
  const launch = await adapter.launch({ scope, staged, chat: { ...chat, chatId: `${chat.chatId}:${input.runId}` }, ...(refuse ? { refuse } : {}) });
  if (!launch) return;
  const scratch = holdScratchCleanup(scope, input.runId);
  const { startupTrace: _trace, ...sessionScope } = scratch.scope;
  const session = adapter.createSession({ scope: sessionScope, chat, address: launch.name, config: launch.config,
    setOwner: launch.setOwner, createSession: launch.createSession, live, forget: () => {} });
  const watch = watchLaunch(turn.spawn);
  try {
    const bound = await bindTurn(session, launch, { ...turn, spawn: watch.spawn });
    if (bound) {
      watch.release();
      await scratch.settle();
      stopAfterTurn(scope, session);
      return bound;
    }
    await session.stop();
    scratch.handBack();
    refuse?.('the live session did not accept this answer');
  } catch (error) {
    await session.stop();
    const cancel = cancellation(scope, input.runId);
    cancel.unsubscribe();
    if (cancel.cancelled()) {
      await scratch.settle();
      throw error;
    }
    scratch.handBack();
    refuse?.(launchFailureCause({ watch, error }));
    scope.logger.warn({ message: `PERSONAL_TOOL_APPROVAL_LAUNCH_FAILED: The agent could not start in a way that can ask first (${describeErrorForLog({ err: error })}).` });
  }
}
