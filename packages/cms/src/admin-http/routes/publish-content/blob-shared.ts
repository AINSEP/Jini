import type { RouteInputContext } from "@jini-ai/core/contracts/server";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";

import { isValidSha256Hex } from "../../../publish/transfer/blob-staging.js";

/**
 * @file The blob routes' shared `:sha` path check runs before the session is read,
 * so those mounts opt into `deferMissingPrincipal`.
 */

/** The `:sha` path segment, refused with the flat 400 unless it is a lowercase 64-hex sha256 digest. @complexity O(1). */
export function blobShaParam({ params }: { params: RouteInputContext["params"] }, _optional: Record<string, never> = {}): string {
  const sha256 = String(params.sha ?? "");
  if (!isValidSha256Hex({ value: sha256 })) rejectRoute({ status: 400, error: "sha must be a lowercase 64-character hex sha256 digest" });
  return sha256;
}
