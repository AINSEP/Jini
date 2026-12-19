import { readBoundedBytes, TEXT_OPEN_FLAGS } from './bounded-read.js';
import { createPackagePathsModule } from './package-paths.js';
import type { AgentPluginLifecyclePorts } from './ports.js';

const maxResourceBytes = 8 * 1024 * 1024;

export interface PluginResourceRequest {
  /** Host-selected installed package. Supply its file index when one is available. */
  readonly plugin: { readonly packageRoot: string; readonly files?: readonly string[] };
  readonly path: string;
  readonly maxBytes: number;
}

export function createPluginResourceReader({ filesystem }: Pick<AgentPluginLifecyclePorts, 'filesystem'>) {
  const paths = createPackagePathsModule({ filesystem });

  /** Read a regular package resource as bytes without executing it. */
  return async function readPluginResource({ plugin, path, maxBytes }: PluginResourceRequest): Promise<Uint8Array> {
    // Keep the allocation bounded even if the caller passes an invalid or unusually large limit.
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > maxResourceBytes) {
      throw new RangeError('Plugin resource byte limit is invalid.');
    }
    // Enforce the index when supplied. Manifest and declaration reads can precede indexing.
    if (plugin.files !== undefined && !plugin.files.includes(path)) throw new Error('Plugin resource is unavailable.');
    const absolute = await paths.assertContainedOnDisk(plugin.packageRoot, path);
    // An installed package contains regular files only. Refuse links added after installation.
    if (await filesystem.realpath(absolute) !== absolute) throw new Error('Plugin resource links are refused.');
    const handle = await filesystem.open(absolute, TEXT_OPEN_FLAGS);
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error('Plugin resource must be a regular file.');
      if (stat.size > maxBytes) throw new RangeError('Plugin resource exceeds its byte limit.');
      const bytes = await readBoundedBytes(handle, maxBytes);
      // The opened file can grow after stat, so the read enforces the same cap.
      if (bytes.byteLength > maxBytes) throw new RangeError('Plugin resource exceeds its byte limit.');
      return bytes;
    } finally {
      await handle.close();
    }
  };
}
