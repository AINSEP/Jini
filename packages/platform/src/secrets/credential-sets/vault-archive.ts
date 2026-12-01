import type { SecretsVaultService } from "./vault.service.js";
import {
  VaultError,
  type VaultKind,
  type VaultMeta,
  type VaultOptions,
  type VaultPutRecord,
} from "@jini-ai/core/contracts/vault";

/** Logical transport only: source workspace, root keys, envelopes and revision history never travel. */
export interface VaultArchiveEntry {
  id: string;
  kind: VaultKind;
  ownerKey: string;
  binding: string | null;
  provider: string | null;
  label: string;
  isDefault: boolean;
  meta: VaultMeta;
  payload: VaultMeta | null;
}

function assertPortable(kind: VaultKind, principalId: string | null): void {
  // Personal and MCP credentials require their own identity/configuration transport, outside v1.
  if (principalId !== null || ["personal-execution", "mcp-env", "mcp-auth"].includes(kind)) throw new VaultError({ code: "context" });
}

/** Validate and re-seal every entry before the host atomically commits any of them. Keeping the
 * transaction in the host lets settings and vault rows join the same commit. Never call put in a
 * loop: a bad later entry must leave the recipient completely unchanged.
 * @throws VaultError or the host's policy error; callers expose a fixed optional-import notice.
 * @example const records = await prepareVaultArchiveRestore({ vault, workspaceId, entries });
 * @complexity O(entries + payload bytes), at most 2,000 entries.
 */
export async function prepareVaultArchiveRestore(
  { vault, workspaceId, entries }: { vault: SecretsVaultService; workspaceId: string; entries: readonly VaultArchiveEntry[] },
  _options: VaultOptions = {},
): Promise<VaultPutRecord[]> {
  if (!Array.isArray(entries) || entries.length > 2000) throw new VaultError({ code: "invalid-record" });
  const ids = new Set<string>();
  const records: VaultPutRecord[] = [];
  for (const entry of entries) {
    assertPortable(entry.kind, null);
    if (ids.has(entry.id)) throw new VaultError({ code: "invalid-record" });
    ids.add(entry.id);
    // Enumerating fields prevents an archive from supplying a revision, principal or workspace.
    records.push(await vault.prepare({ workspaceId, id: entry.id, kind: entry.kind, ownerKey: entry.ownerKey,
      principalId: null, binding: entry.binding, provider: entry.provider, label: entry.label,
      isDefault: entry.isDefault, meta: entry.meta, payload: entry.payload, expectedRevision: null }));
  }
  return records;
}
