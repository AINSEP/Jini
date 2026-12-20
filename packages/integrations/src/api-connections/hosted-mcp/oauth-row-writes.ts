import type { SealedSecret } from "@jini-ai/core/contracts/vault";
import type { GrantFence, GrantKey, GrantRead, GrantWrite } from "../issuance.js";
import { applyInternalChange } from "@jini-ai/core/optimistic-concurrency";
import type { ExternalMcpOAuthRuntimePatch, ExternalMcpServerKey, ExternalMcpServerRecord, ExternalMcpServerRepoPort } from "@jini-ai/core/contracts/hosted-mcp";
import type { HostedMcpSignInPorts } from "./contracts.js";

/**
 * @file The two kinds of write the sign-in makes to an external-MCP row (lost-update design S1, M7).
 *
 * A sign-in step reads the row, then calls a provider over the network, then writes. Writing the
 * whole row back from that early read restores every column the person edited in between (label,
 * enabled flag, tool grants) — a token refresh in flight could re-enable a server an admin had just
 * disabled. So:
 *
 * - {@link writeOAuthRuntime}: the write that only moves OAuth runtime state (tokens, status,
 *   expiry, lease). Names only those columns, is fenced on the credential it read, and leaves
 *   `version` alone so background activity never makes a person's save conflict.
 * - {@link updateRowOnce}: the write that changes columns an editor sees (sign-in configuration, a
 *   forgotten client). Compares the row's `version` and credential pointers in the write; on a miss
 *   it re-reads and re-applies the same change once (M4), then reports the conflict.
 */

type RowRepo = Pick<ExternalMcpServerRepoPort, "findByServerId" | "updateIfVersion" | "updateOAuthRuntime">;

/** The runtime columns of a row built for a status change; everything else on it is ignored. */
export function runtimePatchOf(row: ExternalMcpServerRecord): ExternalMcpOAuthRuntimePatch {
  return { oauthStatus: row.oauthStatus, oauthExpiresAt: row.oauthExpiresAt, oauthRefreshLeaseUntil: row.oauthRefreshLeaseUntil,
    sealedOAuth: row.sealedOAuth, oauthAadVersion: row.oauthAadVersion, updatedAt: row.updatedAt };
}

/**
 * Applies a runtime patch to the credential `record` was read with.
 *
 * @throws the host's re-authorization error when the credential was replaced or removed since the
 *   read: the tokens belong to a credential that is gone, so they are dropped (never written onto
 *   its replacement) and the connection reports that it must be authorized again.
 * @complexity O(1): one conditional write.
 */
export async function writeOAuthRuntime(
  { repo, ports, record, patch }: { repo: Pick<ExternalMcpServerRepoPort, "updateOAuthRuntime">; ports: Pick<HostedMcpSignInPorts, "errors">; record: ExternalMcpServerRecord; patch: ExternalMcpOAuthRuntimePatch },
  options: { expectedConfig?: Pick<ExternalMcpServerRecord, "createdAt" | "version"> } = {},
): Promise<void> {
  const key: ExternalMcpServerKey = { workspaceId: record.workspaceId, serverId: record.serverId };
  if (await repo.updateOAuthRuntime({ key, expectedSealedOAuth: record.sealedOAuth, patch, ...options })) return;
  throw ports.errors.reauthRequired({
    serverId: record.serverId,
    label: record.label,
    cause: new Error(`The OAuth credential of MCP server '${record.serverId}' (workspace '${record.workspaceId}') was replaced or removed while a sign-in write was in flight. The new token set was dropped, not written onto its replacement.`),
  });
}

/**
 * Re-reads the row, lets `build` derive its next state, and writes it conditionally on the version
 * and credentials it read; once more from a fresh read if that missed, then a conflict (M4).
 *
 * @param required.build - Derives the next row from the row just read; `null` means nothing to write.
 * @returns the row as written, or `null` when the row is gone or `build` had nothing to write.
 * @throws {RecordVersionConflictError} when the row changed again between the retry's read and write.
 * @complexity O(1) writes; at most two reads and two builds.
 */
export async function updateRowOnce(
  { repo, key, build }: { repo: RowRepo; key: ExternalMcpServerKey; build: (record: ExternalMcpServerRecord) => Promise<ExternalMcpServerRecord | null> },
  _options = {},
): Promise<ExternalMcpServerRecord | null> {
  return applyInternalChange<ExternalMcpServerRecord>({ recordKind: "MCP server", recordId: key.serverId, read: () => repo.findByServerId(key), build: async current => {
    const next = await build(current);
    return next === null ? null : { ...next, version: current.version + 1 };
  },
    write: ({ current, next }) => repo.updateIfVersion({ record: next, expectedVersion: current.version, replaces: { sealedEnv: current.sealedEnv, sealedOAuth: current.sealedOAuth } }) });
}

/** Read the authentication outcome without exposing envelope or storage errors in logs. */
export type GrantReadDiagnostic = { code: "OAUTH_GRANT_CORRUPT" };

export type StoredGrant = Extract<GrantRead, { kind: "empty" | "sealed" | "corrupt" }>;
type ReplaceableGrant = Extract<StoredGrant, { kind: "empty" | "sealed" }>;

/** The host owns persistence and must apply the comparison inside the writer transaction.
 * A lease must have a fresh epoch for each claim, renew while held, and release only its epoch.
 */
export interface HostedGrantWriter {
  exclusive<T>(key: GrantKey, work: (epoch: number) => Promise<T>): Promise<T>;
  read(key: GrantKey): Promise<StoredGrant>;
  compareAndWrite(
    key: GrantKey,
    epoch: number,
    decide: (current: StoredGrant) => StoredGrant | null,
  ): Promise<boolean>;
}

function sameEnvelope(left: SealedSecret, right: SealedSecret): boolean {
  return left.keyId === right.keyId && left.alg === right.alg
    && left.nonce === right.nonce && left.ciphertext === right.ciphertext;
}

function sameGrant(current: StoredGrant, prior: ReplaceableGrant): boolean {
  // Compare both revisions because an edit can change issuance inputs without rotating tokens.
  if (current.revision.editVersion !== prior.revision.editVersion
    || current.revision.grantRevision !== prior.revision.grantRevision) return false;
  // First writes are fenced too, even when neither snapshot contains a ciphertext.
  if (current.kind === "empty") return prior.kind === "empty";
  return current.kind === "sealed" && prior.kind === "sealed"
    && current.schema === prior.schema && current.state === prior.state
    && sameEnvelope(current.envelope, prior.envelope);
}

function applyGrantWrite(current: ReplaceableGrant, write: GrantWrite): StoredGrant | null {
  const revision = { ...current.revision, grantRevision: current.revision.grantRevision + 1 };
  // A revocation keeps the revision so an older empty snapshot cannot install a grant again.
  if ("revoked" in write) return { kind: "empty", revision };
  // New issuance and completed rotation both publish a sealed envelope and clear the marker.
  if ("sealedOAuth" in write) {
    return { kind: "sealed", envelope: write.sealedOAuth, schema: write.schema, revision, state: "usable" };
  }
  // There is no rotation or evidence to block when the record is empty.
  if (current.kind === "empty") return null;
  // Only an authenticated, usable v2 snapshot can become a pending provider send.
  if ("inFlight" in write && (current.schema !== 2 || current.state !== "usable")) return null;
  return { ...current, revision, state: "blocked" in write ? "blocked" : "in-flight" };
}

export function grantStorageError(): Error {
  return Object.assign(new Error("Hosted OAuth grant storage is unavailable."), {
    code: "OAUTH_GRANT_STORAGE_UNAVAILABLE",
  });
}

/** Adapt the host writer transaction to the integrations grant fence. */
export function createHostedGrantFence(writer: HostedGrantWriter, log: (diagnostic: GrantReadDiagnostic) => void): GrantFence {
  return {
    exclusive: (key, work) => writer.exclusive(key, work),
    async read(key) {
      let result: StoredGrant;
      try {
        result = await writer.read(key);
      } catch {
        // A storage error proves no grant state and can contain host-supplied secret data.
        return { kind: "unavailable", cause: grantStorageError(), retryable: true };
      }
      // Emit only the typed code, since diagnostics must never contain secret material.
      if (result.kind === "corrupt") log({ code: "OAUTH_GRANT_CORRUPT" });
      return result;
    },
    replace: (key, epoch, prior, next) => writer.compareAndWrite(key, epoch, current =>
      sameGrant(current, prior) ? applyGrantWrite(prior, next) : null),
  };
}
