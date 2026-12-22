import { lstat, readdir, readlink, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';

export type DeleteTargetKind = 'file' | 'dir' | 'symlink' | 'missing';
export interface ResolvedDeleteTarget {
  readonly requestedPath: string;
  readonly realPath: string;
  readonly linkTarget?: string;
  readonly exists: boolean;
  readonly kind: DeleteTargetKind;
  readonly sizeOrEntryCount?: number;
  readonly fingerprint?: string;
  readonly source: { kind: 'mcp'; tool: string } | { kind: 'shell'; command: string } | { kind: 'native'; tool: string };
}
export type DeleteApprovalProposal =
  | {
      readonly mode: 'targets';
      readonly targets: readonly ResolvedDeleteTarget[];
      /** Whole-call mode only: each original delete call with the paths it named. */
      readonly calls?: readonly DeleteProposalCall[];
    }
  | { readonly mode: 'raw-command'; readonly command: string; readonly cwd: string; readonly reason: string };
export interface DeleteProposalCall {
  readonly name: string;
  readonly input: unknown;
  readonly paths: readonly string[];
}
export interface DeleteApprovalDecision {
  readonly approved: boolean;
  /** Optional canonical ancestor of an approved provider target, for this turn only. */
  readonly allowDirectoryForTurn?: string;
  readonly reason?: string;
  /** The card timed out with no answer. Refuses the delete whatever `approved` says; a `reason` of
   * exactly `'expired'` (the engine's approval answer) means the same. */
  readonly expired?: boolean;
}
export interface DeleteContext {
  readonly turnId: string;
  readonly workspaceRoot: string;
  readonly signal: AbortSignal;
}
export interface DeleteApprovalPort {
  requestApproval(proposal: DeleteApprovalProposal, ctx: DeleteContext): Promise<DeleteApprovalDecision>;
  validatePath?(realPath: string, workspaceRoot: string): Promise<{ ok: true } | { ok: false; path: string; code: string; reason: string }>;
}
export interface DeleteRequest {
  readonly requestedPath: string;
  readonly source: ResolvedDeleteTarget['source'];
}
export interface DeleteScope extends DeleteContext {
  readonly port: DeleteApprovalPort;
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
  if (answer?.approved === true && answer.expired !== true) return;
  if (answer?.expired === true || answer?.reason === 'expired') {
    throw new DeleteApprovalError('EXPIRED', '', 'The approval card expired before anyone answered. Ask again.');
  }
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

async function canonicalPath(requestedPath: string, root: string) {
  // Normalizing .. before resolving a symlink can select a different victim.
  if (!requestedPath || requestedPath.endsWith(sep) || requestedPath.split(sep).includes('..') || basename(requestedPath) === '.') {
    throw new Error('Ambiguous path');
  }
  const parent = dirname(isAbsolute(requestedPath) ? requestedPath : join(root, requestedPath));
  const path = join(await realpath(parent), basename(requestedPath));
  // A grant may never remove its own workspace or traverse a parent link outside it.
  if (path === root || !withinWorkspace(root, path)) throw new Error('Outside workspace');
  return path;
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
    const path = await canonicalPath(request.requestedPath, root);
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
    const path = await canonicalPath(target.requestedPath, await realpath(scope.workspaceRoot));
    if (path !== target.realPath || await readDeleteRevision(target) !== (target.fingerprint ?? 'missing')) {
      throw new Error('Revision mismatch');
    }
  } catch {
    throw new DeleteApprovalError('CHANGED', target.requestedPath, 'Target changed after proposal');
  }
  checkActive(scope.signal);
}
