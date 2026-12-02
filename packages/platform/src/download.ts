/**
 * @module download
 *
 * A managed-download engine: content-addressable atomic downloads with resume, checksum
 * verification, cross-process locking, a durable manifest, retention pruning, and a
 * copy-and-clear helper for one-shot consumers. Builds on this package's own `fs`/`process`
 * primitives (`atomicCopyFile`, `pathContains`, `removePathBestEffort`, `isProcessAlive`) — no
 * other cross-module dependency.
 */
import { resolve } from "node:path";
import { atomicCopyFile } from "./fs.js";
import { type ActiveTask, type ManagedDownloadOptions, type ManagedDownloadResult, ManagedDownloadError, MANAGED_DOWNLOAD_ERROR_CODES, type ManagedDownloadProgress, type NormalizedTarget, type CopyLease, type DownloadCopyAndClearOptions, type DownloadCopyAndClearResult } from './download-types.js';
import { targetFromOptions, activeKey, targetActiveKey } from './download-target.js';
import { defaultManagedDownloadRegistry, type ManagedDownloadRegistry } from './download-registry.js';
import { runManagedDownload } from './download-state.js';
import { removeManagedDownload } from './download-maintenance.js';
import { statFileSize, hashFile, errorMessage } from './download-store.js';
const DEFAULT_MAX_ATTEMPTS = 3;

/** Optional engine state; omit it to share the process-wide default registry (the historical behaviour). */
export type ManagedDownloadRegistryOptions = { registry?: ManagedDownloadRegistry };

function waitForTask(
  task: ActiveTask,
  options: Pick<ManagedDownloadOptions, "onProgress" | "signal">,
): Promise<ManagedDownloadResult> {
  return new Promise<ManagedDownloadResult>((resolveWait, rejectWait) => {
    if (options.signal?.aborted) {
      rejectWait(new ManagedDownloadError(MANAGED_DOWNLOAD_ERROR_CODES.ABORTED, "download wait was aborted"));
      return;
    }
    const listener = options.onProgress;
    if (listener != null) task.listeners.add(listener);
    const cleanup = () => {
      if (listener != null) task.listeners.delete(listener);
      options.signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      rejectWait(new ManagedDownloadError(MANAGED_DOWNLOAD_ERROR_CODES.ABORTED, "download wait was aborted"));
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    task.promise.then(
      (result) => {
        cleanup();
        resolveWait(result);
      },
      (error: unknown) => {
        cleanup();
        rejectWait(error);
      },
    );
  });
}

export async function managedDownload(
  options: ManagedDownloadOptions,
  { registry = defaultManagedDownloadRegistry }: ManagedDownloadRegistryOptions = {},
): Promise<ManagedDownloadResult> {
  const target = targetFromOptions(options);
  const key = activeKey(target);
  const targetKey = targetActiveKey(target);
  const { tasks: activeTasks, targets: activeTargets } = registry;
  const existingForTarget = activeTargets.get(targetKey);
  if (existingForTarget != null && existingForTarget !== key) {
    throw new ManagedDownloadError(MANAGED_DOWNLOAD_ERROR_CODES.TARGET_CONFLICT, `download target is already active with a different identity: ${target.bucket}/${target.fileName}`);
  }
  const existing = activeTasks.get(key);
  if (existing != null) return await waitForTask(existing, options);

  const listeners = new Set<(progress: ManagedDownloadProgress) => void>();
  const emit = (progress: ManagedDownloadProgress) => {
    for (const listener of listeners) listener(progress);
  };
  const task: ActiveTask = {
    listeners,
    targetKey,
    promise: runManagedDownload(target, {
      emit,
      fetchImpl: options.fetch ?? globalThis.fetch,
      maxAttempts: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      requestHeaders: options.payload.headers,
    }),
  };
  activeTasks.set(key, task);
  activeTargets.set(targetKey, key);
  task.promise.finally(() => {
    activeTasks.delete(key);
    if (activeTargets.get(targetKey) === key) activeTargets.delete(targetKey);
  }).catch(() => undefined);
  return await waitForTask(task, options);
}

function acquireCopyLease(target: NormalizedTarget, { copyLeases }: ManagedDownloadRegistry): CopyLease {
  const key = targetActiveKey(target);
  const state = copyLeases.get(key) ?? { clearRequested: false, count: 0, removeOptions: null };
  state.count += 1;
  copyLeases.set(key, state);
  return { key };
}

async function requestClearAfterCopy(target: NormalizedTarget, registry: ManagedDownloadRegistry): Promise<"deferred" | "removed"> {
  const key = targetActiveKey(target);
  const state = registry.copyLeases.get(key);
  if (state != null && state.count > 1) {
    state.clearRequested = true;
    state.removeOptions = { basePath: target.basePath, bucket: target.bucket, fileName: target.fileName };
    return "deferred";
  }
  await removeManagedDownload({ basePath: target.basePath, bucket: target.bucket, fileName: target.fileName }, { registry });
  return "removed";
}

async function releaseCopyLease(lease: CopyLease, registry: ManagedDownloadRegistry): Promise<void> {
  const { copyLeases } = registry;
  // `acquireCopyLease` always populates `copyLeases.get(key)` synchronously
  // before returning a lease, and this module's only caller
  // (`downloadCopyAndClear`) releases each lease exactly once, in its own
  // `finally` block — both functions are fully synchronous (no `await`
  // inside either), so there is no interleaving window in which another
  // caller could delete the entry first. The map entry is therefore always
  // present here.
  const state = copyLeases.get(lease.key)!;
  state.count -= 1;
  if (state.count > 0) return;
  copyLeases.delete(lease.key);
  if (state.clearRequested && state.removeOptions != null) {
    await removeManagedDownload(state.removeOptions, { registry }).catch(() => undefined);
  }
}

/** Copy the download to `outputPath` (or accept identical existing bytes) and verify the checksum. */
async function copyVerifiedOutput({ target, sourcePath, outputPath }: { target: NormalizedTarget; sourcePath: string; outputPath: string }): Promise<void> {
  const existingOutput = await statFileSize({ path: outputPath });
  if (existingOutput != null) {
    const existingDigest = await hashFile({ path: outputPath, algorithm: target.checksum.algorithm }).catch(() => null);
    if (existingDigest !== target.checksum.value) {
      throw new ManagedDownloadError(MANAGED_DOWNLOAD_ERROR_CODES.OUTPUT_CONFLICT, `output already exists with different bytes: ${outputPath}`);
    }
    return;
  }
  await atomicCopyFile({ sourcePath, destinationPath: outputPath });
  const copiedDigest = await hashFile({ path: outputPath, algorithm: target.checksum.algorithm });
  if (copiedDigest !== target.checksum.value) {
    throw new ManagedDownloadError(MANAGED_DOWNLOAD_ERROR_CODES.CHECKSUM_MISMATCH, "copied output checksum did not match requested payload");
  }
}

export async function downloadCopyAndClear(
  options: DownloadCopyAndClearOptions,
  { registry = defaultManagedDownloadRegistry }: ManagedDownloadRegistryOptions = {},
): Promise<DownloadCopyAndClearResult> {
  const target = targetFromOptions(options);
  if (typeof options.outputPath !== "string" || options.outputPath.length === 0 || options.outputPath.includes("\0")) {
    throw new ManagedDownloadError(MANAGED_DOWNLOAD_ERROR_CODES.INVALID_TARGET, "outputPath must be a non-empty path");
  }
  // `path.resolve()` always returns an absolute path by contract (same
  // guarantee `normalizeBasePath` above already relies on), so a follow-up
  // `isAbsolute` check here could never be false for any string input.
  const outputPath = resolve(options.outputPath);
  const lease = acquireCopyLease(target, registry);
  try {
    const downloaded = await managedDownload(options, { registry });
    await copyVerifiedOutput({ target, sourcePath: downloaded.path, outputPath });
    let cleanup: "deferred" | "removed" = "removed";
    let cleanupWarning: string | undefined;
    try {
      cleanup = await requestClearAfterCopy(target, registry);
    } catch (error) {
      cleanupWarning = errorMessage({ error });
    }
    return {
      bytes: downloaded.bytes,
      cleanup,
      ...(cleanupWarning == null ? {} : { cleanupWarning }),
      outputPath,
      reusedComplete: downloaded.reusedComplete,
      resumed: downloaded.resumed,
    };
  } finally {
    await releaseCopyLease(lease, registry);
  }
}
