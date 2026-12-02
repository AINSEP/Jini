import type { VaultContext, VaultSummary } from "@jini-ai/core/contracts/vault";
import type { CredentialTokenHint } from "@jini-ai/core/contracts/site/secrets-credential-token";

/** Shared identity/hint projections must not load vendor persistence or host vault policy. */
export function credentialScope({ workspaceId, kind, ownerKey, id }: { workspaceId: string; kind: "vendor" | "source-control" | "custom"; ownerKey: string; id?: string }, _optional: Record<string, never> = {}): VaultContext & { id?: string } {
  return { workspaceId, kind, ownerKey, principalId: null, binding: null, ...(id === undefined ? {} : { id }) };
}
/** Safe read-model hints require no open and never hydrate summaries one credential at a time. */
export function credentialHint({ record }: { record: Pick<VaultSummary, "tokenLength" | "last4"> }, _optional: Record<string, never> = {}): CredentialTokenHint | null {
  return record.tokenLength === null ? null : { length: record.tokenLength, last4: record.tokenLength >= 12 ? record.last4 : null };
}

