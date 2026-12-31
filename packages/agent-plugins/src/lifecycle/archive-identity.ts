import { manifestPaths, manifestText } from './external-layout.js';
/** Reads who a package archive is without extracting it: nothing is written to disk. */
import { AgentPluginInstallError } from "../core/install-errors.js";
import {
  AGENT_PLUGIN_INSTALL_LIMITS as LIMITS, assertEntryCountWithinCap, normalizeEntryPathOrThrow,
  symlinkRejectionMessage, verifyArchiveBytes,
} from "./install.js";
import { parseInstalledManifestText } from "./installed-package-index.js";
import type { AgentPluginLifecyclePorts } from "./ports.js";
import type { AgentPluginArchiveEntry, AgentPluginArchiveReaderPort } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";

export interface ReadAgentPluginArchiveIdentityRequired {
  readonly archive: Uint8Array;
  /** Lowercase hex SHA-256 the archive must hash to, checked before it is parsed. */
  readonly expectedSha256: string;
  readonly archiveReader: AgentPluginArchiveReaderPort;
}

export interface AgentPluginArchiveIdentity {
  /** The manifest `name`, which is the installed plugin's local id. */
  readonly pluginId: string;
  /** The publisher-qualified id (`publisher/name`, or `unknown/<name>` when none is declared). */
  readonly id: string;
  readonly version: string | undefined;
  readonly archiveDigest: string;
}

/** The text of one file entry, bounded by the same per-file cap as extraction. */
async function readEntryText({ entry }: { entry: Extract<AgentPluginArchiveEntry, { kind: 'file' }> }): Promise<string> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of entry.openReadStream({})) {
    bytes += chunk.byteLength;
    if (bytes > LIMITS.maxFileBytes) {
      throw new AgentPluginInstallError({ code: "DECOMPRESSION_BOMB", message: `archive file 'plugin.json' exceeded the ${LIMITS.maxFileBytes}-byte cap while decompressing` });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The root `plugin.json` text. Only that entry is opened; the rest are passed over. */
async function readManifestText({ ports, entries }: {
  ports: AgentPluginLifecyclePorts; entries: AsyncIterable<AgentPluginArchiveEntry>;
}): Promise<string> {
  const candidates = new Map<string, string>();
  for await (const entry of entries) {
    if (entry.kind !== 'file' && entry.kind !== 'directory') {
      throw new AgentPluginInstallError({ code: "SYMLINK_ENTRY_REJECTED", message: symlinkRejectionMessage(entry) });
    }
    const file = normalizeEntryPathOrThrow({ ports, entryPath: entry.entryPath });
    if (!manifestPaths.includes(file) || entry.kind !== 'file') continue;
    if (candidates.has(file)) throw new AgentPluginInstallError({ code: "DUPLICATE_ENTRY", message: "duplicate archive entry 'plugin.json'" });
    // Read while the reader is on this entry: a streaming reader cannot go back to it.
    candidates.set(file, await readEntryText({ entry }));
  }
  const selected = manifestPaths.find(file => candidates.has(file));
  if (!selected) throw new AgentPluginInstallError({ code: "MANIFEST_MISSING", message: "the archive does not contain a plugin.json at its root" });
  return manifestText(selected, candidates.get(selected)!);
}

/**
 * The id and version an install of `archive` would have. It does not validate the rest of the
 * package, so a later install can still refuse it.
 * @throws {AgentPluginInstallError} for the archive and manifest faults an install would report.
 * @complexity O(e) entry metadata plus the bytes of `plugin.json`.
 */
export async function readAgentPluginArchiveIdentity({ ports, required }: {
  ports: AgentPluginLifecyclePorts; required: ReadAgentPluginArchiveIdentityRequired;
}): Promise<AgentPluginArchiveIdentity> {
  const { archive, expectedSha256, archiveReader } = required;
  const archiveDigest = verifyArchiveBytes({ archive, expectedSha256 });
  await assertEntryCountWithinCap(archiveReader.entries({ archive }));
  const text = await readManifestText({ ports, entries: archiveReader.entries({ archive }) });
  const { manifest } = parseInstalledManifestText({ ports, text });
  // The shared parser always assigns an id, `unknown/<name>` at the least.
  return { pluginId: manifest.name, id: manifest.id!, version: manifest.version, archiveDigest };
}
