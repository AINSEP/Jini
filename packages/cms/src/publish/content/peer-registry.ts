import type { PublishContentPeerView } from "@jini-ai/core/contracts/site/cms-publish-content";
import type { ResolvedDestinationCredential } from "./destination-credential.js";
import { nowIso, type Clock } from "@jini-ai/core/primitives";
import { isUniqueViolation } from "@jini-ai/core/contracts/storage";
import { VaultError, type VaultRecord, type KeyringPort, type SecretSealerPort } from "@jini-ai/core/contracts/vault";
import { peerRecord, peerScope, type PeerVaultServicePort, type PublishContentPeerVaultBinding, type PublishContentPeerRecord, type PublishContentPeerRepoPort } from "./peer-vault.js";
export { VaultPublishContentPeerRepo, type PeerVaultServiceOptions, type PeerVaultServicePort, type PublishContentPeerVaultBinding, type PublishContentPeerRecord, type PublishContentPeerRepoPort } from "./peer-vault.js";
import { hasForbiddenRawUrlCharacter } from "@jini-ai/core/contracts/server/verified-origin";
import { normalizePeerBaseUrl } from "./peer-url.js";
import { PublishContentPeerCredentialMissingError, PublishContentPeerDuplicateLabelError, PublishContentPeerNotFoundError, PublishContentPeerSecretStoreUnconfiguredError, PublishContentPeerValidationError } from "./peers.js";

/**
 * @file Publish-content peer registry.
 *
 * `publish-peer` vault CRUD — a named remote install this workspace can push content to or pull it
 * from. A peer is a URL plus a sealed API key and nothing else (plan §0b: never a platform
 * identifier, so the same row works against any container host, cloud or a bare VPS).
 *
 * TWO STRICTLY SEPARATED OPERATIONS, the same discipline
 * `features/deployments/publish-credentials/store.ts` documents and for the same reason:
 *
 * - {@link toPeerSummary} / {@link listPublishContentPeers} / {@link getPublishContentPeerSummary} —
 *   read model only. Never decrypts, never touches `sealer`/`keyring` at all, so neither can fail
 *   on a misconfigured site key. This is what every route response is built from.
 * - {@link resolvePeerCredential} — the ONLY function in this module that decrypts. Its one
 *   legitimate caller is the outbound transport driver (`peer-transport.ts`), server-side and
 *   human-gated behind `publish_content.apply`. It is named to say "decrypts" out loud so a future
 *   caller cannot reach for it the way a generically-named `getPeer` would invite.
 *
 * WHAT MAY LEAVE THE SERVER: {@link PublishContentPeerSummary} has no field capable of carrying
 * secret material — `masked` (a display hint derived from the key, never the key) and
 * `hasCredential` (a boolean) are the only credential-shaped fields that exist on it. The sealed
 * columns are not merely omitted from the read model; the read model has nowhere to put them.
 *
 * STORAGE SHAPE: Jini's vault owns persistence, JSON sealing and context-bound AAD. The site
 * key remains installation-owned; no vendor secret-store dependency is introduced here. The vault
 * lifecycle service, metadata parser, kind id and owner key are host values carried by
 * {@link PublishContentPeerVaultBinding} on the repository.
 */

/**
 * The read model every peers route returns. FROZEN CONTRACT (Task 10's dispatch): `masked` and
 * `hasCredential` are the only credential-shaped fields that ever leave the server — no
 * `sealedCiphertext`, `sealedNonce`, `sealedKeyId` or `sealedAlg` in any response body, log line,
 * error message or report, ever. Enforced by construction: this type has no field capable of
 * carrying one.
 */
export type PublishContentPeerSummary = PublishContentPeerView;

/** Read-side deps: NO sealer, NO keyring — see this file's header. */
export interface PublishContentPeerReadDeps {
  readonly repo: PublishContentPeerRepoPort;
}

/** Write-side deps. `sealer`/`keyring` are the shared ADR-058 instances every other credential table
 *  in the host uses. */
export interface PublishContentPeerWriteDeps extends PublishContentPeerReadDeps {
  readonly sealer: SecretSealerPort;
  readonly keyring: KeyringPort;
  readonly clock: Clock;
  readonly idGen: { newId(): string };
}

/** Jini owns hint length policy; the feature keeps its existing display format.
 * @complexity O(n) in the key length. */
export function maskApiKey({ apiKey, binding }: { apiKey: string; binding: Pick<PublishContentPeerVaultBinding, "tokenHint"> }, _optional = {}): string {
  const hint = binding.tokenHint({ token: apiKey });
  return `••••${hint.last4 ?? ""}`;
}

/** Keep feature permissions at the calling route/tool; restrict this adapter to its own kind.
 * @complexity O(1); constructing a service performs no I/O.
 */
function peerVault({ repo, sealer, keyring, now }: {
  repo: PublishContentPeerRepoPort; sealer: SecretSealerPort; keyring?: KeyringPort; now?: () => string;
}, _options = {}): PeerVaultServicePort {
  const unavailable = async (): Promise<never> => { throw new Error("peer read cannot access keyring"); };
  const scope = peerScope({ binding: repo.binding });
  return repo.binding.createService({ repo: repo.vault, sealer,
    keyring: keyring ?? { activeKey: unavailable, derive: unavailable, deriveSigningSecret: unavailable },
    now: now ?? (() => new Date().toISOString()), newId: () => { throw new Error("peer ID must be supplied"); },
    authorize: async ({ context }) => {
      if (context.kind !== scope.kind || context.ownerKey !== scope.ownerKey || context.principalId !== null) throw new VaultError({ code: "context" });
    },
  });
}

/**
 * The one projection from a stored row to what a route may return.
 *
 * @complexity O(1) — fixed-shape field mapping.
 */
export function toPeerSummary({ record }: { record: PublishContentPeerRecord }, _optional = {}): PublishContentPeerSummary {
  return {
    id: record.id,
    label: record.label,
    baseUrl: record.baseUrl,
    remoteWorkspaceId: record.remoteWorkspaceId,
    masked: record.masked,
    hasCredential: record.sealed !== null,
  };
}

/** Longest accepted `label`/`remoteWorkspaceId`/`apiKey` — a bound on what one operator-typed field
 *  can push into a row, so a paste accident cannot write an unbounded value. */
const MAX_FIELD_LENGTH = 512;

/** @complexity O(1). */
function requireBoundedField({ value, field }: { value: unknown; field: string }, _optional = {}): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed === "") {
    throw new PublishContentPeerValidationError({ message: `'${field}' is required and must be a non-empty string` });
  }
  if (trimmed.length > MAX_FIELD_LENGTH) {
    throw new PublishContentPeerValidationError({ message: `'${field}' must be at most ${MAX_FIELD_LENGTH} characters` });
  }
  return trimmed;
}

/** @complexity O(n) in the length of `raw`. */
function requireBaseUrl({ raw }: { raw: unknown }, _optional = {}): string {
  const trimmed = requireBoundedField({ value: raw, field: "baseUrl" });
  const result = normalizePeerBaseUrl({ raw: trimmed, hasForbiddenRawUrlCharacter });
  if ("error" in result) throw new PublishContentPeerValidationError({ message: result.error });
  return result.baseUrl;
}

export interface CreatePeerInput {
  readonly workspaceId: string;
  readonly label: unknown;
  readonly baseUrl: unknown;
  readonly remoteWorkspaceId: unknown;
  readonly apiKey: unknown;
}

/**
 * Validates, seals and inserts a new peer. The row id is minted here (`deps.idGen`), never
 * caller-supplied — the AAD binds it, so a caller able to choose it could pre-compute an AAD.
 *
 * @returns The read model, never the record — a create response carries no more than a list row.
 * @throws {PublishContentPeerValidationError} on any unusable field.
 * @throws {PublishContentPeerDuplicateLabelError} when the label is already taken in this workspace.
 * @throws {PublishContentPeerSecretStoreUnconfiguredError} when the site key is unavailable.
 * @complexity O(1) — one seal and one insert.
 */
export async function createPublishContentPeer(
  { deps, input }: {
    deps: PublishContentPeerWriteDeps;
    input: CreatePeerInput;
  },
  _optional = {}
): Promise<PublishContentPeerSummary> {
  const label = requireBoundedField({ value: input.label, field: "label" });
  const baseUrl = requireBaseUrl({ raw: input.baseUrl });
  const remoteWorkspaceId = requireBoundedField({ value: input.remoteWorkspaceId, field: "remoteWorkspaceId" });
  const apiKey = requireBoundedField({ value: input.apiKey, field: "apiKey" });

  const id = deps.idGen.newId();
  const now = nowIso({ clock: deps.clock });
  try {
    await peerVault({ ...deps, now: () => now }).put({ ...peerScope({ binding: deps.repo.binding }), workspaceId: input.workspaceId, id,
      binding: null, expectedRevision: null, label, meta: { baseUrl, remoteWorkspaceId },
      payload: { apiKey }, hintToken: apiKey });
  } catch (err) {
    await rethrowPeerWriteError(deps, { err, workspaceId: input.workspaceId, label });
  }
  return { id, label, baseUrl, remoteWorkspaceId, masked: maskApiKey({ apiKey, binding: deps.repo.binding }), hasCredential: true };
}

export interface UpdatePeerInput {
  readonly workspaceId: string;
  readonly id: string;
  /** Every field is optional: an absent key means "leave it alone", which is what makes a rename
   *  possible without re-typing the credential. An explicitly supplied `apiKey` is ALWAYS resealed
   *  as a fresh ciphertext — never a re-wrap of the stored one. */
  readonly label?: unknown;
  readonly baseUrl?: unknown;
  readonly remoteWorkspaceId?: unknown;
  readonly apiKey?: unknown;
}

/**
 * Applies a partial update to an existing peer.
 *
 * @throws {PublishContentPeerNotFoundError} when no row exists for `(workspaceId, id)`.
 * @complexity O(1) — one read, at most one seal, one update.
 */
export async function updatePublishContentPeer(
  { deps, input }: {
    deps: PublishContentPeerWriteDeps;
    input: UpdatePeerInput;
  },
  _optional = {}
): Promise<PublishContentPeerSummary> {
  const target = { workspaceId: input.workspaceId, id: input.id };
  const found = await deps.repo.findById(target);
  const current = found && await deps.repo.vault.find(target);
  if (!current) throw new PublishContentPeerNotFoundError({ message: `peer '${input.id}' was not found` });

  // Omitted fields must come from the same snapshot as the revision guarding the write.
  const existing = peerRecord({ record: current, binding: deps.repo.binding });
  const label = input.label === undefined ? existing.label : requireBoundedField({ value: input.label, field: "label" });
  const baseUrl = input.baseUrl === undefined ? existing.baseUrl : requireBaseUrl({ raw: input.baseUrl });
  const remoteWorkspaceId = input.remoteWorkspaceId === undefined ? existing.remoteWorkspaceId
    : requireBoundedField({ value: input.remoteWorkspaceId, field: "remoteWorkspaceId" });
  const now = nowIso({ clock: deps.clock });
  if (input.apiKey === undefined) {
    const meta = keepsPeerAddress(input) ? undefined
      : deps.repo.binding.parseMeta({ meta: { ...current.meta, baseUrl, remoteWorkspaceId } });
    await updatePeerMetadata(deps, { current, label, meta, updatedAt: now });
    return toPeerSummary({ record: { ...existing, label, baseUrl, remoteWorkspaceId, updatedAt: now } });
  }
  const apiKey = requireBoundedField({ value: input.apiKey, field: "apiKey" });
  try {
    await peerVault({ ...deps, now: () => now }).put({ ...peerScope({ binding: deps.repo.binding }), workspaceId: input.workspaceId, id: input.id,
      binding: null, expectedRevision: current.revision, label, meta: { ...current.meta, baseUrl, remoteWorkspaceId },
      payload: { apiKey }, hintToken: apiKey });
  } catch (err) {
    await rethrowPeerWriteError(deps, { err, workspaceId: input.workspaceId, label, excludeId: input.id });
  }
  return { id: input.id, label, baseUrl, remoteWorkspaceId, masked: maskApiKey({ apiKey, binding: deps.repo.binding }), hasCredential: true };
}

/**
 * Every peer in a workspace, as read models.
 * @complexity O(n) in the workspace's peer count (one repo read plus one projection each).
 */
export async function listPublishContentPeers(
  { deps, input }: {
    deps: PublishContentPeerReadDeps;
    input: { workspaceId: string };
  },
  _optional = {}
): Promise<PublishContentPeerSummary[]> {
  const records = await deps.repo.listByWorkspace(input);
  return records.map((record) => toPeerSummary({ record }));
}

/**
 * One peer's read model.
 * @returns `null` when no row exists — a route decides whether that is a 404.
 * @complexity O(1).
 */
export async function getPublishContentPeerSummary(
  { deps, input }: {
    deps: PublishContentPeerReadDeps;
    input: { workspaceId: string; id: string };
  },
  _optional = {}
): Promise<PublishContentPeerSummary | null> {
  const record = await deps.repo.findById(input);
  return record ? toPeerSummary({ record }) : null;
}

/**
 * Idempotent delete — removing an already-absent peer is not an error.
 * @complexity O(1).
 */
export async function deletePublishContentPeer(
  { deps, input }: {
    deps: PublishContentPeerReadDeps;
    input: { workspaceId: string; id: string };
  },
  _optional = {}
): Promise<void> {
  await deps.repo.delete(input);
}

/** What {@link resolvePeerCredential} hands the transport driver: everything needed to dial the
 *  peer, with the opened key. NEVER serialize this — see this file's header. */
export type ResolvedPeerCredential = ResolvedDestinationCredential;

/**
 * THE ONLY DECRYPTING FUNCTION IN THIS MODULE — see this file's header before adding a caller.
 *
 * @throws {PublishContentPeerNotFoundError} when no row exists.
 * @throws {PublishContentPeerCredentialMissingError} when the row carries no sealed credential.
 * @throws {PublishContentPeerSecretStoreUnconfiguredError} when the site key is unavailable or the
 * ciphertext fails auth-tag verification — a typed error rather than whatever raw error
 * `SecretSealerPort.open()` produced, so a boundary never renders a driver message.
 * @complexity Two row reads and one AEAD open; no group scan.
 */
export async function resolvePeerCredential(
  { deps, input }: {
    deps: { repo: PublishContentPeerRepoPort; sealer: SecretSealerPort };
    input: { workspaceId: string; id: string };
  },
  _optional = {}
): Promise<ResolvedPeerCredential> {
  const record = await deps.repo.findById(input);
  if (!record) throw new PublishContentPeerNotFoundError({ message: `peer '${input.id}' was not found` });
  if (!record.sealed) {
    throw new PublishContentPeerCredentialMissingError({ message: `peer '${record.label}' has no saved credential; add one before pushing or pulling` });
  }

  let apiKey: string;
  try {
    const opened = await peerVault(deps).get({ ...peerScope({ binding: deps.repo.binding }), ...input, binding: null });
    if (typeof opened?.payload?.apiKey !== "string") throw new VaultError({ code: "invalid-record" });
    apiKey = opened.payload.apiKey;
  } catch {
    // Raw crypto/driver errors can describe secrets; only the feature's safe error crosses out.
    throw new PublishContentPeerSecretStoreUnconfiguredError({ message: `peer '${record.label}' credential could not be opened` });
  }

  return {
    id: record.id,
    label: record.label,
    baseUrl: record.baseUrl,
    remoteWorkspaceId: record.remoteWorkspaceId,
    apiKey,
  };
}

/**
 * Saves (or refreshes) the row for a destination this install is CONNECTED to — a site whose
 * publishing is authorized by the derived site key handshake rather than by a pasted key.
 *
 * `sealed: null` IS the marker, and it needs no migration or new column because it was previously
 * unreachable: {@link createPublishContentPeer} always seals, and {@link updatePublishContentPeer}
 * can only replace a sealed value, so no existing row can be null. `destination-credential.ts` is
 * the one reader of that distinction.
 *
 * The address identifies a connection among metadata-only rows. A saved peer can use the same
 * address and must keep its credential when a connection is refreshed. A label already held by
 * another retained row falls back to the full address.
 *
 * **At most one connected row per workspace.** Connecting to a different address moves the
 * connection — the previous connected row is removed, not left beside the new one. This is not a
 * policy choice; it is what the authorisation layer already does. `publish-trust/connect.ts` writes
 * the grant through `provisioning.connect`, which merges by source installation id and so
 * "replaces this computer's own entry" on every connect, and `disconnectDestination` takes no
 * address because there is only ever one entry to remove. A second `sealed: null` row is therefore
 * not a second connection; it is a row describing an authorisation that no longer exists, and every
 * reader used to take whichever such row the repository listed first (sol review 2026-09-20, High
 * finding 4: the operator is shown "connected", and Publish silently targets the stale site).
 *
 * @returns The read model, which by construction can carry no credential-shaped field.
 * @complexity O(n) in the workspace's peer count (one list scan), plus one write and at most one
 * delete per superseded connection (at most one in practice, since this rule keeps it at one).
 */
/**
 * The one destination this install is CONNECTED to, or `null`.
 *
 * The single definition of "which connected row do we mean", so the three readers that ask —
 * `routes/publish-content/destination.ts`'s view, and `publish-content/tool-registrations.ts`'s
 * readiness and publish handlers — cannot drift apart or answer differently for the same rows.
 *
 * {@link saveConnectedDestination} keeps at most one connected row per workspace, so in practice
 * there is nothing to choose between. The tie-break exists for rows written before that rule
 * (sol review 2026-09-20, High finding 4, where every reader took whichever row the repository
 * happened to list first): this install holds exactly ONE grant, `provisioning.connect` replaces it
 * on every connect, so the only row that grant can possibly authorise is the most recently written
 * one. Picking by repository order could return a connection that no longer exists and publish
 * someone's content to the wrong site.
 *
 * A peer with a sealed key is deliberately NOT a candidate: it is a destination the owner
 * configured by hand, not a connection, and `destination.ts` must not report one as "connected"
 * with `hasCredential: false`.
 *
 * @complexity O(n) in the workspace's peer count.
 */
export function selectConnectedDestination(
  { rows }: { rows: readonly PublishContentPeerRecord[] }, _optional = {}
): PublishContentPeerRecord | null {
  let chosen: PublishContentPeerRecord | null = null;
  for (const row of rows) {
    if (row.sealed !== null) continue;
    if (chosen === null || row.updatedAt > chosen.updatedAt) chosen = row;
  }
  return chosen;
}

export async function saveConnectedDestination(
  { deps, input }: {
    deps: PublishContentPeerReadDeps & { clock: Clock; idGen: { newId(): string } };
    input: { workspaceId: string; label: string; baseUrl: string; remoteWorkspaceId: string };
  },
  _optional = {}
): Promise<PublishContentPeerSummary> {
  const baseUrl = requireBaseUrl({ raw: input.baseUrl });
  const remoteWorkspaceId = requireBoundedField({ value: input.remoteWorkspaceId, field: "remoteWorkspaceId" });
  const existing = await deps.repo.listByWorkspace({ workspaceId: input.workspaceId });
  const match = existing.find((row) => row.sealed === null && row.baseUrl === baseUrl) ?? null;

  // Connecting to a different site MOVES the connection; it does not add a second one. See this
  // function's doc comment for why a second connected row cannot describe anything real. Only
  // `sealed === null` rows are superseded — a peer the owner configured by hand with a pasted key
  // is untouched, exactly as `removeConnectedDestination` refuses to delete one.
  const superseded = existing.filter((row) => row.sealed === null && row.baseUrl !== baseUrl);
  const supersededIds = new Set(superseded.map((row) => row.id));

  const wanted = requireBoundedField({ value: input.label, field: "label" });
  const takenByAnother = existing.some(
    (row) => row.label === wanted && row.id !== match?.id && !supersededIds.has(row.id)
  );
  const label = takenByAnother ? baseUrl : wanted;

  const now = nowIso({ clock: deps.clock });
  const record: PublishContentPeerRecord = {
    workspaceId: input.workspaceId,
    id: match?.id ?? deps.idGen.newId(),
    label,
    baseUrl,
    remoteWorkspaceId,
    // Never a key: a connected destination authenticates by proving possession of the site key
    // at publish time, so there is nothing to store between publishes.
    sealed: null,
    masked: null,
    aadVersion: 1,
    createdAt: match?.createdAt ?? now,
    updatedAt: now,
  };

  // Superseded rows go BEFORE the new one lands, deliberately. The grant has already been rewritten
  // for the new site by the time this runs, so if the write below fails the two possible end states
  // are "no connected row" (the owner is told to connect again — `connect.ts` makes clicking it
  // again explicitly safe) and "the stale row plus the new one", which is the state this whole rule
  // exists to prevent. Being briefly disconnected is truthful; publishing to the wrong site is not.
  for (const row of superseded) await deps.repo.delete({ workspaceId: input.workspaceId, id: row.id });

  if (match) await deps.repo.update({ record });
  else await deps.repo.insert({ record });
  return toPeerSummary({ record });
}

/**
 * Removes the row for a connected destination, by address.
 *
 * Refuses to touch a row that carries a sealed key — disconnecting must never silently delete a
 * peer the owner configured by hand with a credential they would then have to find again.
 *
 * @returns `true` when a row was removed.
 * @complexity O(n) in the workspace's peer count, plus at most one delete.
 */
export async function removeConnectedDestination(
  { deps, input }: {
    deps: PublishContentPeerReadDeps;
    input: { workspaceId: string; baseUrl: string };
  },
  _optional = {}
): Promise<boolean> {
  const rows = await deps.repo.listByWorkspace({ workspaceId: input.workspaceId });
  const match = rows.find((row) => row.baseUrl === input.baseUrl && row.sealed === null);
  if (!match) return false;
  await deps.repo.delete({ workspaceId: input.workspaceId, id: match.id });
  return true;
}

/** The same vault-write failure policy governs create and credential replacement.
 * Recognises the `(workspace_id, label)` UNIQUE index rejecting a write, from any database
 * (`isUniqueViolation`, storage kernel: SQLite's message, Postgres SQLSTATE 23505).
 * @complexity O(n) in the message length, plus a workspace vault read for conflicts. */
async function rethrowPeerWriteError(
  { repo }: PublishContentPeerReadDeps,
  { err, workspaceId, label, excludeId }: { err: unknown; workspaceId: string; label: string; excludeId?: string },
): Promise<never> {
  if (isUniqueViolation({ err })) throw new PublishContentPeerDuplicateLabelError({ message: `a peer labelled '${label}' already exists in this workspace` });
  if (err instanceof VaultError && err.code === "conflict") {
    const rows = await repo.listByWorkspace({ workspaceId });
    if (rows.some(row => row.id !== excludeId && row.label === label)) throw new PublishContentPeerDuplicateLabelError({ message: `a peer labelled '${label}' already exists in this workspace` });
  }
  if (err instanceof VaultError) throw err;
  throw new PublishContentPeerSecretStoreUnconfiguredError({ message: "publish-content peer secret store is unconfigured" });
}

async function updatePeerMetadata({ repo }: PublishContentPeerReadDeps, { current, label, meta, updatedAt }: {
  current: VaultRecord; label: string; meta: VaultRecord["meta"] | undefined; updatedAt: string;
}): Promise<void> {
  const { workspaceId, id, revision } = current;
  try {
    if (meta === undefined && repo.vault.patchLabel) {
      await repo.vault.patchLabel({ workspaceId, id, expectedRevision: revision, label, updatedAt });
    } else {
      await repo.vault.put({ record: { ...current, label, meta: meta ?? current.meta, updatedAt, revision: revision + 1 }, expectedRevision: revision });
    }
  } catch (err) {
    if (!(err instanceof VaultError) && !isUniqueViolation({ err })) throw err;
    await rethrowPeerWriteError({ repo }, { err, workspaceId, label, excludeId: id });
  }
}

function keepsPeerAddress(input: UpdatePeerInput) {
  return input.baseUrl === undefined && input.remoteWorkspaceId === undefined;
}
