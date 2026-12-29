/**
 * @module binding
 * What any live session needs for one owner turn, whether the chat keeps its process or the run
 * takes one for this turn alone.
 */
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

/** An unattended run never uses the setting that lets an interactive user waive a missing card. */
export function waivesDeleteCard({ approvals, agentBehavior }: Pick<MutableRunInput, 'approvals' | 'agentBehavior'>) {
  return approvals !== 'unattended' && agentBehavior?.allowDeleteWithoutApproval === true;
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
  const nativeDeleteApproval = deleteApprovalBinding(scope.options.nativeDeleteApproval, scope.lifecycle, input.runId);
  const personalTools = personalToolBinding({ scope, input });
  return { input, launch, staged: { closeToolConnection: endpoint?.cleanup, ...(personalTools ? { personalTools } : {}),
    ...(nativeDeleteApproval ? { nativeDeleteApproval, allowDeleteWithoutApproval: waivesDeleteCard(staged.prepared.admitted.input) } : {}),
    ...(home ? { home: { path: home.path, retain } } : {}) } };
}

/** Apply a live session's own environment only to the child it starts. */
export async function liveEnvironment(session: LiveSession, staged: StagedLaunch, binding: LiveBinding) {
  return session.prepareEnvironment?.({ env: staged.childEnv, staged: binding.staged });
}
