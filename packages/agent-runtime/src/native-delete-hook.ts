import { realpath } from 'node:fs/promises';
import { isAbsolute, sep } from 'node:path';
import { askDeleteApproval, assertDeleteFresh, DeleteApprovalError, resolveDeleteTarget, withinWorkspace,
  type DeleteScope, type ResolvedDeleteTarget } from './delete-approval.js';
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

async function runShell(operation: Shell, scope: DeleteScope, execute: NativeExecution) {
  const cwd = await realpath(operation.cwd);
  if (!withinWorkspace(await realpath(scope.workspaceRoot), cwd)) throw new DeleteApprovalError('INVALID_PATH', cwd, 'Outside workspace');
  operation = { ...operation, cwd };
  const plan = classifyDeleteShell(operation.command);
  if (plan.mode !== 'targets') {
    if (plan.mode === 'raw-command') {
      await askDeleteApproval({ mode: plan.mode, command: operation.command, cwd, reason: 'Cannot bound shell effects' }, scope);
    }
    await launch(operation, [], scope, execute);
    return [];
  }
  const targets = await shellTargets(operation, plan.paths, scope);
  // cp/mv to a directory select an implicit child. Following an output link can escape the root.
  const unsafe = targets.find(t => t.kind === 'symlink' || t.kind === 'dir');
  if (plan.overwrite && unsafe) throw new DeleteApprovalError('INVALID_PATH', unsafe.realPath, 'Indirect overwrite');
  await askDeleteApproval({ mode: 'targets', targets }, scope);
  if (plan.splitPrefix) {
    return runSeparate(scope, targets, execute, target => ({
      ...operation, command: plan.splitPrefix + " '" + target.realPath.replaceAll("'", "'\\''") + "'",
    }));
  }
  // A move is one operation even though both source and destination need revisions.
  await launch(operation, targets, scope, execute);
  return targets.map(t => ({ path: t.requestedPath, status: 'deleted' as const }));
}

export function createNativeDeleteHook(scope: DeleteScope): NativeDeleteHook {
  return async (operation, execute) => {
    try {
      if (operation.kind === 'shell') return await runShell(operation, scope, execute);
      if (!operation.paths.length) throw new DeleteApprovalError('INVALID_PATH', '', 'No targets');
      const source = { kind: 'native' as const, tool: operation.tool };
      const targets = await Promise.all(operation.paths.map(requestedPath => resolveDeleteTarget({ requestedPath, source }, scope)));
      await askDeleteApproval({ mode: 'targets', targets }, scope);
      return await runSeparate(scope, targets, execute, target => ({ ...operation, paths: [target.realPath] }));
    } catch (error) {
      return [failure(error)];
    }
  };
}
