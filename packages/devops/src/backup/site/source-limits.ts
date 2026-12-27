import type { SiteBackupHostLimit, SiteBackupLimits, SkippedSiteBackupFile } from "./sources.js";

const MIB = 1024 * 1024;

/** One decimal place, dropped when it is `.0` (`100 MiB`, not `100.0 MiB`). */
function oneDecimal({ value }: { value: number }, _optional: Record<string, never> = {}): string {
  return value.toFixed(1).replace(/\.0$/, "");
}

/** `123 B`, `4.2 KiB`, `12.5 MiB`, `1 GiB` — for messages and the confirmation dialog. */
export function formatByteSize({ bytes }: { bytes: number }, _optional: Record<string, never> = {}): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MIB) return `${oneDecimal({ value: bytes / 1024 })} KiB`;
  if (bytes < 1024 * MIB) return `${oneDecimal({ value: bytes / MIB })} MiB`;
  return `${oneDecimal({ value: bytes / (1024 * MIB) })} GiB`;
}

/**
 * Leaves out every disk file over the host's per-file limit, each named in `skipped` with its size,
 * so one huge video does not cost the whole backup (2026-10-06: the owner asked for a full backup
 * that just works). The database is not a disk file here: an oversized snapshot still fails the plan
 * in {@link checkSiteBackupLimits}, because a backup without its database is not a backup.
 *
 * @complexity O(n).
 */
export function skipOversizedFiles<T extends { path: string; bytes: number }>({ files, host }: { files: readonly T[]; host: SiteBackupHostLimit }, _optional: Record<string, never> = {}): { files: T[]; skipped: SkippedSiteBackupFile[] } {
  const maxFileBytes = host.maxFileBytes;
  if (maxFileBytes === undefined) return { files: [...files], skipped: [] };
  const skipped = files
    .filter((file) => file.bytes > maxFileBytes)
    .map((file) => ({ path: file.path, reason: `${formatByteSize({ bytes: file.bytes })}, over ${host.label}'s ${formatByteSize({ bytes: maxFileBytes })} per-file limit` }));
  return { files: files.filter((file) => file.bytes <= maxFileBytes), skipped };
}

export type SiteBackupLimitsResult = { ok: true; totalBytes: number } | { ok: false; message: string };

/**
 * Checks a backup against `limits` (the host's own caps) and the host's own per-file limit (when its
 * plugin declares one) before anything is uploaded. A file over the per-file limit is refused, never truncated or split — and EVERY such file is named, so one retry
 * after removing them is enough. The plan runs {@link skipOversizedFiles} over the disk files first,
 * so in practice only an oversized database snapshot reaches this refusal.
 *
 * @complexity O(n) in the file count.
 */
export function checkSiteBackupLimits({ files, host, limits }: { files: readonly { path: string; bytes: number }[]; host: SiteBackupHostLimit; limits: SiteBackupLimits }, _optional: Record<string, never> = {}): SiteBackupLimitsResult {
  const maxFileBytes = host.maxFileBytes;
  const oversized = maxFileBytes === undefined ? [] : files.filter((file) => file.bytes > maxFileBytes);
  if (maxFileBytes !== undefined && oversized.length > 0) {
    // The exact byte count too: a file 1 byte over rounds to the limit's own size.
    const named = oversized.map((file) => `${file.path} (${formatByteSize({ bytes: file.bytes })}, ${file.bytes} bytes)`).join(", ");
    return {
      ok: false,
      message: `${oversized.length} file(s) exceed ${host.label}'s ${formatByteSize({ bytes: maxFileBytes })} per-file limit and cannot be backed up: ${named}. Nothing is truncated or split; remove or shrink these, or turn off the scope that holds them.`,
    };
  }
  if (files.length > limits.maxFiles) {
    return { ok: false, message: `the backup has ${files.length} files, over the ${limits.maxFiles}-file cap. Turn off a scope (media usually holds the most files) and plan again.` };
  }
  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
  if (totalBytes > limits.maxTotalBytes) {
    return { ok: false, message: `the backup totals ${formatByteSize({ bytes: totalBytes })}, over the ${formatByteSize({ bytes: limits.maxTotalBytes })} cap. Turn off a scope (media usually holds the most bytes) and plan again.` };
  }
  return { ok: true, totalBytes };
}
