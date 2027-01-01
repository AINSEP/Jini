import { VaultError, type KeyringPort, type SealedSecret, type SecretSealerPort, type VaultIdentity, type VaultKind, type VaultMeta, type VaultRecord, type VaultRepoPort } from "@jini-ai/core/contracts/vault";

/** The opened-credential vault lifecycle the host supplies (seal on put, open on get). */
export interface PeerVaultServicePort {
  put(input: VaultIdentity & { provider: null; expectedRevision: number | null; label: string; meta: VaultMeta; payload: VaultMeta; hintToken: string }): Promise<unknown>;
  get(input: VaultIdentity): Promise<{ payload: VaultMeta | null } | null>;
}

/** What the adapter hands the host's service factory; the host adds its own metadata parsers. */
export interface PeerVaultServiceOptions {
  readonly repo: VaultRepoPort;
  readonly sealer: SecretSealerPort;
  readonly keyring: KeyringPort;
  now(): string;
  newId(): string;
  authorize(input: { context: { kind: string; ownerKey: string; principalId: string | null } }): Promise<void>;
}

/**
 * Host vault wiring for peers. `kind` and `ownerKey` are bound into every sealed peer record's AAD:
 * a peer key already at rest only opens under the exact values it was sealed with.
 */
export interface PublishContentPeerVaultBinding {
  readonly kind: VaultKind;
  readonly ownerKey: string;
  /** Host complete-shape metadata parser for `kind` (applied on writes and on every read). */
  parseMeta(input: { meta: unknown }): VaultMeta;
  createService(options: PeerVaultServiceOptions): PeerVaultServicePort;
  /** Host hint-length policy for the display suffix of a key. */
  tokenHint(input: { token: string }): { last4: string | null };
  compareByLabel(a: VaultRecord, b: VaultRecord): number;
}

/** The existing peer record projected from the vault (`sealed` is the DB's opaque {@link SealedSecret};
 *  the raw API key only exists in memory after {@link resolvePeerCredential} opens it). */
export interface PublishContentPeerRecord {
  readonly workspaceId: string;
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly remoteWorkspaceId: string;
  readonly sealed: SealedSecret | null;
  /** Display-only hint derived from the key at seal time (see {@link maskApiKey}) — held in the
   *  clear deliberately, the same "public label, not secret material" reasoning
   *  `publishCredentialSets.accountLabel` documents. */
  readonly masked: string | null;
  /** Compatibility version; vault AAD is owned by Jini. */
  readonly aadVersion: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Workspace-scoped persistence for {@link PublishContentPeerRecord} (ADR-007 §1). `insert`/`update`
 *  may reject on the `(workspace_id, label)` UNIQUE index; this module turns that driver error into
 *  {@link PublishContentPeerDuplicateLabelError} rather than propagating it raw. */
export interface PublishContentPeerRepoPort {
  readonly vault: VaultRepoPort;
  /** The host vault wiring sealing and projection share, so both use one AAD scope. */
  readonly binding: PublishContentPeerVaultBinding;
  insert(required: { record: PublishContentPeerRecord }, optional?: {}): Promise<void>;
  /** Full-row replace by `(workspaceId, id)`. */
  update(required: { record: PublishContentPeerRecord }, optional?: { preserveCredential?: boolean }): Promise<void>;
  findById(input: { workspaceId: string; id: string }, optional?: {}): Promise<PublishContentPeerRecord | null>;
  /** Every peer a workspace has saved. Inherently small — bounded by how many peers a human types
   *  into this one form, never by a caller-supplied N — so no pagination or cap, the same reasoning
   *  `VendorCredentialSetRepoPort.listByWorkspace` records. */
  listByWorkspace(input: { workspaceId: string }, optional?: {}): Promise<PublishContentPeerRecord[]>;
  /** No-op (not an error) if no row exists — matches this feature's DELETE route contract. */
  delete(input: { workspaceId: string; id: string }, optional?: {}): Promise<void>;
}

/** The fixed vault context every peer row lives in. @complexity O(1). */
export function peerScope({ binding }: { binding: PublishContentPeerVaultBinding }, _options = {}) {
  return { kind: binding.kind, ownerKey: binding.ownerKey, principalId: null, provider: null } as const;
}

/** Vault to the existing internal record; summaries never expose the envelope.
 * @complexity O(metadata size) validation, then fixed projection.
 */
export function peerRecord({ record, binding }: { record: VaultRecord; binding: PublishContentPeerVaultBinding }, _options = {}): PublishContentPeerRecord {
  const wrongKind = record.kind !== binding.kind || record.ownerKey !== binding.ownerKey;
  if (wrongKind || record.principalId !== null || record.provider !== null || record.binding !== null) throw new VaultError({ code: "context" });
  const meta = binding.parseMeta({ meta: record.meta });
  return { workspaceId: record.workspaceId, id: record.id, label: record.label, baseUrl: meta.baseUrl as string,
    remoteWorkspaceId: meta.remoteWorkspaceId as string, sealed: record.sealed,
    masked: peerRecordHint({ record }),
    aadVersion: 1, createdAt: record.createdAt, updatedAt: record.updatedAt };
}

/** Thin compatibility facade: Jini owns storage, uniqueness, defaults and revision CAS.
 * Metadata-only connected destinations retain the nullable envelope marker.
 * The host supplies the vault adapter and the {@link PublishContentPeerVaultBinding} (kind, owner key,
 * metadata parser, lifecycle service) that every existing sealed row was written under.
 */
export class VaultPublishContentPeerRepo implements PublishContentPeerRepoPort {
  constructor({ vault, binding }: { vault: VaultRepoPort; binding: PublishContentPeerVaultBinding }, _options = {}) { this.vault = vault; this.binding = binding; }
  readonly vault: VaultRepoPort;
  readonly binding: PublishContentPeerVaultBinding;

  async insert({ record }: { record: PublishContentPeerRecord }): Promise<void> {
    await this.write({ record, existing: null });
  }

  async update({ record }: { record: PublishContentPeerRecord }, { preserveCredential = false } = {}): Promise<void> {
    const existing = await this.vault.find(record);
    if (!existing) return;
    peerRecord({ record: existing, binding: this.binding });
    // Keep the credential and the revision used for this write from the same read.
    const current = preserveCredential ? { ...record, sealed: existing.sealed } : record;
    await this.write({ record: current, existing });
  }

  /** Preserve opaque bytes for metadata edits; Jini guards the replacement revision.
   * @complexity O(metadata size), one read and one CAS write; only conflicts query labels.
   */
  private async write({ record, existing }: { record: PublishContentPeerRecord; existing: VaultRecord | null }): Promise<void> {
    const saved = replacementPeerRecord({ record, existing, binding: this.binding });
    try { await this.vault.put({ record: saved, expectedRevision: existing?.revision ?? null }); }
    catch (err) {
      if (await vaultLabelConflicts({ vault: this.vault, err, record, binding: this.binding })) {
        throw new Error("UNIQUE constraint failed: publish_content_peers.workspace_id, publish_content_peers.label", { cause: err });
      }
      throw err;
    }
  }
  async findById(input: { workspaceId: string; id: string }): Promise<PublishContentPeerRecord | null> {
    const record = await this.vault.find(input);
    return record ? peerRecord({ record, binding: this.binding }) : null;
  }
  async listByWorkspace(input: { workspaceId: string }): Promise<PublishContentPeerRecord[]> {
    // Label order, as before the vault (the label index drove the scan); the vault lists by id.
    return (await this.vault.list({ ...peerScope({ binding: this.binding }), ...input })).sort((a, b) => this.binding.compareByLabel(a, b)).map(record => peerRecord({ record, binding: this.binding }));
  }
  async delete(input: { workspaceId: string; id: string }): Promise<void> {
    const existing = await this.vault.find(input);
    if (!existing) return;
    peerRecord({ record: existing, binding: this.binding });
    await this.vault.delete({ ...input, expectedRevision: existing.revision });
  }
}

/** Read-only hint projection retains the legacy length threshold without opening the envelope. */
function peerRecordHint({ record }: { record: VaultRecord }, _options = {}): string | null {
  if (!record.sealed) return null;
  const last4 = record.tokenLength !== null && record.tokenLength >= 12 ? record.last4?.slice(-4) ?? "" : "";
  return `••••${last4}`;
}

/** Preserve opaque envelope bytes and vault defaults when the feature edits metadata. */
function replacementPeerRecord({ record, existing, binding }: { record: PublishContentPeerRecord; existing: VaultRecord | null; binding: PublishContentPeerVaultBinding }, _options = {}): VaultRecord {
  const meta = binding.parseMeta({ meta: { ...existing?.meta, baseUrl: record.baseUrl, remoteWorkspaceId: record.remoteWorkspaceId } });
  return { ...peerScope({ binding }), workspaceId: record.workspaceId, id: record.id, binding: null,
    label: record.label, meta, sealed: record.sealed, updatedAt: record.updatedAt,
    ...peerRevisionFields({ record, existing }),
    ...(record.sealed ? { last4: existing?.last4 ?? null, tokenLength: existing?.tokenLength ?? null } : { last4: null, tokenLength: null }) };
}

function peerRevisionFields({ record, existing }: { record: PublishContentPeerRecord; existing: VaultRecord | null }, _options = {}): Pick<VaultRecord, "isDefault" | "revision" | "createdAt"> {
  return { isDefault: existing?.isDefault ?? false, revision: (existing?.revision ?? 0) + 1, createdAt: existing?.createdAt ?? record.createdAt };
}

async function vaultLabelConflicts({ vault, err, record, binding }: { vault: VaultRepoPort; err: unknown; record: PublishContentPeerRecord; binding: PublishContentPeerVaultBinding }, _options = {}): Promise<boolean> {
  return err instanceof VaultError && err.code === "conflict" &&
    (await vault.list({ ...peerScope({ binding }), workspaceId: record.workspaceId })).some(row => row.id !== record.id && row.label === record.label);
}
