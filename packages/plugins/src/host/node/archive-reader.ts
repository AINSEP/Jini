/**
 * Binds the bounded ZIP policy to a host-selected streaming reader. Keep unreviewed bytes off
 * disk; only the normal installer may publish a verified package. Parsing stays with the reader,
 * while limits, paths, aliases, duplicates, streamed counts and refusals stay in archive-policy.
 */
import { readPluginArchive, type PluginArchiveReaderPort } from "./archive-policy.js";
import { PluginInstallError } from "./install.js";

export interface CreatePluginArchiveReaderRequired {
  /** The host injects its library adapter; this package never imports another domain's reader. */
  readonly createReader: (required: { readonly rejectSpecialUnixEntry: () => never }) => PluginArchiveReaderPort;
}

export type PluginArchiveReadPort = (
  required: { readonly archive: Uint8Array },
  optional?: { readonly reader?: PluginArchiveReaderPort },
) => Promise<Map<string, Buffer>>;

/**
 * Creates one reader and returns the installer's bounded archive port. The early special-entry
 * refusal preserves the same plain-words policy error even for links shaped like directories.
 * A per-call reader override keeps alternate readers subject to the same bounded policy.
 */
export function createPluginArchiveReader(
  { createReader }: CreatePluginArchiveReaderRequired,
  _optional: Record<string, never> = {},
): PluginArchiveReadPort {
  const reader = createReader({
    rejectSpecialUnixEntry: () => {
      throw new PluginInstallError("PLUGIN_PACKAGE_UNSAFE", "ZIP links and special entries are not allowed.");
    },
  });
  return (required, optional = {}) => readPluginArchive({ archive: required.archive, reader: optional.reader ?? reader });
}

export { openLazyZip, ZipLimitError, ZipSourceReadError } from "./lazy-zip-reader.js";
export type { LazyZipArchive, LazyZipDecoder, LazyZipEntry, LazyZipLimits, LazyZipOptions } from "./lazy-zip-reader.js";
