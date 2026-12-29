import { realpath } from 'node:fs/promises';
import { isAbsolute, sep } from 'node:path';
import { askDeleteApproval, assertDeleteFresh, DeleteApprovalError, resolveDeleteTarget, withinWorkspace,
  type DeleteApprovalProposal, type DeleteScope, type ResolvedDeleteTarget } from './delete-approval.js';
import { classifyDeleteShell, type NativeDeleteHook, type NativeExecution, type NativeOperation } from './native-delete-policy.js';
import { failure, type DeleteOutcome } from './delete-message.js';

type Shell = Extract<NativeOperation, { kind: 'shell' }>;

async function launch(operation: NativeOperation, targets: ResolvedDeleteTarget[], scope: DeleteScope, execute: NativeExecution) {
  for (const target of targets) await assertDeleteFresh(target, scope);
  if (scope.signal.aborted) throw new DeleteApprovalError('CANCELLED', '', 'Turn ended');
  await execute(operation, targets);
}

async function runSeparate(scope: DeleteScope, targets: ResolvedDeleteTarget[], execute: NativeExecution,
  operationFor: (target: ResolvedDeleteTarget) => NativeOperation) {
  const results: DeleteOutcome[] = [];
  for (const target of targets) {
    const path = target.requestedPath;
    try {
      // Never pass an absent operand to a delayed executor.
      if (target.exists) await launch(operationFor(target), [target], scope, execute);
      else await assertDeleteFresh(target, scope);
      results.push({ path, status: target.exists ? 'deleted' : 'missing' });
    } catch (error) {
      results.push(failure(error, path));
    }
  }
  return results;
}

async function shellTargets(operation: Shell, paths: string[], scope: DeleteScope) {
  const source = { kind: 'shell' as const, command: operation.command };
  return Promise.all(paths.map(async path => {
    // Preserve .. for the resolver to reject instead of normalizing through a link.
    const requestedPath = isAbsolute(path) ? path : operation.cwd + sep + path;
    return resolveDeleteTarget({ requestedPath, source }, scope);
  }));
}

/** Resolve the exact same operands for an individual request and a whole assistant message. */
export async function nativeProposal(operation: NativeOperation, scope: DeleteScope): Promise<DeleteApprovalProposal | undefined> {
  return proposalFor(await canonicalOperation(operation), scope);
}

async function canonicalOperation(operation: NativeOperation): Promise<NativeOperation> {
  return operation.kind === 'shell' ? { ...operation, cwd: await realpath(operation.cwd) } : operation;
}

async function proposalFor(operation: NativeOperation, scope: DeleteScope): Promise<DeleteApprovalProposal | undefined> {
  if (operation.kind === 'native') {
    if (!operation.paths.length) throw new DeleteApprovalError('INVALID_PATH', '', 'No targets');
    const source = { kind: 'native' as const, tool: operation.tool };
    const targets = await Promise.all(operation.paths.map(requestedPath => resolveDeleteTarget({ requestedPath, source }, scope)));
    return { mode: 'targets', targets };
  }
  const plan = classifyDeleteShell(operation.command);
  if (plan.mode === 'pass') return;
  const { cwd } = operation;
  if (!scope.allowExternalTargets && !withinWorkspace(await realpath(scope.workspaceRoot), cwd)) {
    throw new DeleteApprovalError('INVALID_PATH', cwd, 'Outside workspace');
  }
  if (plan.mode === 'raw-command') return { mode: plan.mode, command: operation.command, cwd, reason: plan.reason };
  const targets = await shellTargets(operation, plan.paths, scope);
  // Following a link can destroy a file outside the listed path.
  const indirect = targets.find(t => t.kind === 'symlink' || t.kind === 'dir');
  if (plan.followsLinks && indirect) {
    throw new DeleteApprovalError('INVALID_PATH', indirect.realPath, 'shred needs a regular file: a link or folder hides what would be destroyed');
  }
  return { mode: 'targets', targets };
}

async function runShell(operation: Shell, targets: ResolvedDeleteTarget[], scope: DeleteScope, execute: NativeExecution) {
  const plan = classifyDeleteShell(operation.command);
  if (plan.mode !== 'targets') {
    await launch(operation, [], scope, execute);
    return [];
  }
  if (plan.splitPrefix) {
    return runSeparate(scope, targets, execute, target => ({
      ...operation, command: plan.splitPrefix + " '" + target.realPath.replaceAll("'", "'\\''") + "'",
    }));
  }
  // A command without a per-file form, such as `shred -u`, runs once after every target is checked.
  await launch(operation, targets, scope, execute);
  return targets.map(t => ({ path: t.requestedPath, status: 'deleted' as const }));
}

function checkShellDirectory(requested: Shell, canonical: Shell, scope: DeleteScope, execute: NativeExecution): NativeExecution {
  return async (operation, targets) => {
    // The live CLI releases its original call, so check the original directory spelling.
    const current = await realpath(requested.cwd).catch(() => undefined);
    if (current !== canonical.cwd) throw new DeleteApprovalError('CHANGED', requested.cwd, 'Working directory changed');
    if (scope.signal.aborted) throw new DeleteApprovalError('CANCELLED', '', 'Turn ended');
    await execute(operation, targets);
  };
}

function isOrdinary(operation: NativeOperation) {
  return operation.kind === 'shell' && classifyDeleteShell(operation.command).mode === 'pass';
}

export function createNativeDeleteHook(scope: DeleteScope, { wholeCall = false }: { wholeCall?: boolean } = {}): NativeDeleteHook {
  return async (requested, execute) => {
    try {
      // Workspace, cancel and turn checks belong to deletes. An ordinary command just runs.
      if (isOrdinary(requested)) {
        await execute(requested, []);
        return [];
      }
      const operation = await canonicalOperation(requested);
      const release = requested.kind === 'shell' && operation.kind === 'shell'
        ? checkShellDirectory(requested, operation, scope, execute) : execute;
      const proposal = await proposalFor(operation, scope);
      if (proposal) await askDeleteApproval(proposal, scope);
      const targets = proposal?.mode === 'targets' ? [...proposal.targets] : [];
      // A live protocol can only release the original call. Check the entire set first.
      if (wholeCall) {
        await launch(operation, targets, scope, release);
        return [];
      }
      if (operation.kind === 'shell') return await runShell(operation, targets, scope, release);
      return await runSeparate(scope, targets, execute, target => ({ ...operation, paths: [target.realPath] }));
    } catch (error) {
      return [failure(error)];
    }
  };
}
