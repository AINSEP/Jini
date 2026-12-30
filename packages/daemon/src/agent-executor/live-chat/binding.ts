/**
 * @module binding
 * What any live session needs for one owner turn, whether the chat keeps its process or the run
 * takes one for this turn alone.
 */
import type { AgentBehaviorSettings } from '@jini-ai/core/settings';
import type { ChildProcess } from 'node:child_process';
import type { ExecutorScope, MutableRunInput, StagedLaunch } from '../launch.js';
import { duringApprovalWait, personalToolBinding } from './personal-tools.js';
import type { LiveBinding, LiveLaunch, LiveSession } from './session.js';

export type Spawn = (invocation: StagedLaunch['invocation'], env?: NodeJS.ProcessEnv) => { child: ChildProcess; ready: Promise<void> };

/** Resolves when the cancel listener fires. The listener is removed by `unsubscribe`. */
export function cancellation(scope: ExecutorScope, runId: string) {
  let cancelled = false;
  let wake: () => void = () => {};
  const signal = new Promise<void>(resolve => { wake = resolve; });
  const unsubscribe = scope.lifecycle.onCancelRequested({ runId, listener: () => { cancelled = true; wake(); } });
  return { signal, unsubscribe, cancelled: () => cancelled };
}

export function deleteApprovalBinding(
  port: ExecutorScope['options']['nativeDeleteApproval'],
  lifecycle: ExecutorScope['lifecycle'] | undefined,
  runId: string,
) {
  if (!port) return;
  const { validatePath } = port;
  return {
    ...(validatePath ? { validatePath: validatePath.bind(port) } : {}),
    requestApproval: (...[proposal, context]: Parameters<typeof port.requestApproval>) => lifecycle
      ? duringApprovalWait({ lifecycle }, runId, context.signal, () => port.requestApproval(proposal, context))
      : port.requestApproval(proposal, context),
  };
}

/** Only the two delete switches matter here. One that is left out is off. */
export type DeleteSwitches = Partial<Pick<AgentBehaviorSettings, 'allowDeleteWithoutApproval' | 'allowDeleteWithoutAsking'>>;
type DeleteSettings = Pick<MutableRunInput, 'approvals'> & { agentBehavior?: DeleteSwitches | undefined };

/** The person turned "delete without asking" on. It holds for unattended runs too: nobody has to be there. */
export function deletesWithoutAsking({ agentBehavior }: Pick<DeleteSettings, 'agentBehavior'>) {
  return agentBehavior?.allowDeleteWithoutAsking === true;
}

/** The delete port for one run: it answers yes itself while "delete without asking" is on.
 * The host's path check still applies. */
export function runDeletePort(port: ExecutorScope['options']['nativeDeleteApproval'], input: DeleteSettings): ExecutorScope['options']['nativeDeleteApproval'] {
  if (!port || !deletesWithoutAsking(input)) return port;
  const { validatePath } = port;
  return { ...(validatePath ? { validatePath: validatePath.bind(port) } : {}), requestApproval: async () => ({ approved: true }) };
}

/** With both native file writes and the shell off, the agent has no way of its own to delete. */
export function cannotDeleteNatively({ nativeCapabilities }: Pick<MutableRunInput, 'nativeCapabilities'>) {
  return nativeCapabilities?.fileWrite === false && nativeCapabilities?.shell === false;
}

/** Whether this run may go without a delete card. The setting for a card that cannot be shown is for
 * someone at the chat, so an unattended run does not use it. "Delete without asking" is separate.
 * The earlier wording:
 * > an unattended run never uses the setting that lets an interactive user waive a missing card. */
export function waivesDeleteCard(input: DeleteSettings) {
  return deletesWithoutAsking(input)
    || (input.approvals !== 'unattended' && input.agentBehavior?.allowDeleteWithoutApproval === true);
}

export function sessionBinding({ scope, input, launch, staged }: {
  scope: ExecutorScope; input: LiveBinding['input']; launch: LiveLaunch; staged: StagedLaunch;
}): LiveBinding {
  const endpoint = staged.prepared.resources.preparedHttpMcp;
  const resources = staged.prepared.resources;
  const home = resources.preparedRunHome;
  const retain = () => {
    // The first process keeps reading this home after the owner run's cleanup.
    resources.preparedRunHome = null;
    return home!.cleanup;
  };
  const port = runDeletePort(scope.options.nativeDeleteApproval, staged.prepared.admitted.input);
  const nativeDeleteApproval = deleteApprovalBinding(port, scope.lifecycle, input.runId);
  const personalTools = personalToolBinding({ scope, input });
  return { input, launch, staged: { closeToolConnection: endpoint?.cleanup, ...(personalTools ? { personalTools } : {}),
    ...(nativeDeleteApproval ? { nativeDeleteApproval, allowDeleteWithoutApproval: waivesDeleteCard(staged.prepared.admitted.input) } : {}),
    ...(home ? { home: { path: home.path, retain } } : {}) } };
}

/** Apply a live session's own environment only to the child it starts. */
export async function liveEnvironment(session: LiveSession, staged: StagedLaunch, binding: LiveBinding) {
  return session.prepareEnvironment?.({ env: staged.childEnv, staged: binding.staged });
}
