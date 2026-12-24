import { lstat, readdir, readlink, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';

import type { DeleteApprovalDecision, DeleteApprovalProposal, DeleteApprovalPort, DeleteContext, ResolvedDeleteTarget } from '@jini-ai/core/contracts/agents/live-chat-session';
export type { DeleteTargetKind, ResolvedDeleteTarget, DeleteApprovalProposal, DeleteProposalCall, DeleteApprovalDecision, DeleteContext, DeleteApprovalPort } from '@jini-ai/core/contracts/agents/live-chat-session';

export interface DeleteRequest {
  readonly requestedPath: string;
  readonly source: ResolvedDeleteTarget['source'];
}
export interface DeleteScope extends DeleteContext {
  readonly port: DeleteApprovalPort;
  /** Live native calls can propose external paths. Other executors retain workspace confinement. */
  readonly allowExternalTargets?: boolean;
}
export class DeleteApprovalError extends Error {
  constructor(readonly code: 'INVALID_PATH' | 'DENIED' | 'EXPIRED' | 'CANCELLED' | 'CHANGED', readonly path: string, reason: string) {
    super(`${code}: ${path}: ${reason}`);
  }
}

function checkActive(signal: AbortSignal) {
  if (signal.aborted) throw new DeleteApprovalError('CANCELLED', '', 'Turn ended');
}

function assertApproved(answer: DeleteApprovalDecision | undefined) {
  // Only an explicit boolean grant authorizes work across the host boundary.
  if (answer?.expired === true || answer?.reason === 'expired') {
    throw new DeleteApprovalError('EXPIRED', '', 'The approval card expired before anyone answered. Ask again.');
  }
  if (answer?.approved === true) return;
  throw new DeleteApprovalError('DENIED', '', answer?.reason ?? 'Approval denied');
}

/** Do not depend on the host settling a withdrawn card. */
export async function askDeleteApproval(proposal: DeleteApprovalProposal, scope: DeleteScope) {
  const { signal, port, turnId, workspaceRoot } = scope;
  checkActive(signal);
  let withdraw!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    withdraw = () => reject(new DeleteApprovalError('CANCELLED', '', 'Turn ended'));
    signal.addEventListener('abort', withdraw, { once: true });
  });
  try {
    const answer = await Promise.race([cancelled, Promise.resolve().then(() => {
      checkActive(signal);
      return port.requestApproval(structuredClone(proposal), { signal, turnId, workspaceRoot });
    })]);
    checkActive(signal);
    assertApproved(answer);
    return answer;
  } catch (error) {
    checkActive(signal);
    if (error instanceof DeleteApprovalError) throw error;
    throw new DeleteApprovalError('DENIED', '', 'Approval unavailable');
  } finally {
    signal.removeEventListener('abort', withdraw);
  }
}

export function withinWorkspace(root: string, path: string) {
  const child = relative(root, path);
  return !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep);
}

async function canonicalPath(requestedPath: string, root: string, external = false) {
  // Normalizing .. before resolving a symlink can select a different victim.
  if (!external && requestedPath.split(sep).includes('..')) throw new Error('Ambiguous path');
  if (!requestedPath || requestedPath.endsWith(sep) || ['.', '..'].includes(basename(requestedPath))) {
    throw new Error('Ambiguous path');
  }
  const parent = dirname(isAbsolute(requestedPath) ? requestedPath : root + sep + requestedPath);
  const path = join(await realpath(parent), basename(requestedPath));
  // A grant may never remove its own workspace or traverse a parent link outside it.
  checkBoundary(path, root, external);
  return path;
}

function checkBoundary(path: string, root: string, external: boolean) {
  if (path === root || (!external && !withinWorkspace(root, path))) throw new Error('Outside workspace');
}

async function snapshot(path: string) {
  try {
    const stat = await lstat(path, { bigint: true });
    const fingerprint = `${stat.dev}:${stat.ino}:${stat.mtimeNs}`;
    return { stat, fingerprint };
  } catch (error) {
    // Permission and I/O failures must never look like an absent target.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function describe(request: DeleteRequest, realPath: string): Promise<ResolvedDeleteTarget> {
  const current = await snapshot(realPath);
  if (!current) return { ...request, realPath, exists: false, kind: 'missing' };
  const { stat, fingerprint } = current;
  const base = { ...request, realPath, exists: true, fingerprint, sizeOrEntryCount: Number(stat.size) };
  // Inspect the directory entry itself, including dangling links.
  if (stat.isSymbolicLink()) return { ...base, kind: 'symlink', linkTarget: await readlink(realPath) };
  if (stat.isDirectory()) return { ...base, kind: 'dir', sizeOrEntryCount: (await readdir(realPath)).length };
  if (!stat.isFile()) throw new Error('Unsupported file kind');
  return { ...base, kind: 'file' };
}

export async function resolveDeleteTarget(request: DeleteRequest, scope: DeleteScope) {
  checkActive(scope.signal);
  try {
    const root = await realpath(scope.workspaceRoot);
    const path = await canonicalPath(request.requestedPath, root, scope.allowExternalTargets);
    const validation = await scope.port.validatePath?.(path, root);
    if (scope.port.validatePath && validation?.ok !== true) throw new Error(validation?.reason ?? 'Validation failed');
    return await describe(request, path);
  } catch (error) {
    throw new DeleteApprovalError('INVALID_PATH', request.requestedPath, String(error));
  }
}

/** Stateless revision reader. A redirected parent invalidates even an unchanged inode. */
export async function readDeleteRevision(target: ResolvedDeleteTarget): Promise<string> {
  const parent = dirname(target.realPath);
  if (await realpath(parent) !== parent) return 'redirected';
  return (await snapshot(target.realPath))?.fingerprint ?? 'missing';
}

export async function assertDeleteFresh(target: ResolvedDeleteTarget, scope: DeleteScope) {
  try {
    // Also re-resolve the original spelling so a retargeted ancestor cannot reuse approval.
    const path = await canonicalPath(target.requestedPath, await realpath(scope.workspaceRoot), scope.allowExternalTargets);
    if (path !== target.realPath || await readDeleteRevision(target) !== (target.fingerprint ?? 'missing')) {
      throw new Error('Revision mismatch');
    }
  } catch {
    throw new DeleteApprovalError('CHANGED', target.requestedPath, 'Target changed after proposal');
  }
  checkActive(scope.signal);
}
