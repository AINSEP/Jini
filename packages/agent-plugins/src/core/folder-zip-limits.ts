import { FolderZipError } from "./folder-zip-error.js";

/** The plugin archive readers' entry cap, also used by the encoder unless a host opts in. */
export const FOLDER_MAX_FILES = 4096;
export const ZIP_UINT16_MAX = 0xffff;
export const ZIP64_UINT32_MARKER = 0xffffffff;

export function folderZipFileLimit({ maxFiles = FOLDER_MAX_FILES }: { maxFiles?: number }): number {
  // Keep an invalid numeric setting from disabling the cap, and bound the 16-bit entry count.
  const requested = Number.isNaN(maxFiles) ? FOLDER_MAX_FILES : Math.floor(maxFiles);
  return Math.max(0, Math.min(requested, ZIP_UINT16_MAX));
}

export function checkZipCentralOffset({ offset }: { offset: number }): void {
  // Central-directory and local-header offsets are 32-bit fields with an all-ones ZIP64 marker.
  if (offset >= ZIP64_UINT32_MARKER) {
    throw new FolderZipError("too-large", "ZIP central directory offset exceeds the non-ZIP64 limit.");
  }
}
