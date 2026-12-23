import { createHash } from "node:crypto";

import type { PublishContentOutcomeRow } from "./plan-rows.js";
import type { PackedEntity } from "../transfer/index.js";

/** Stable command key for one source version; reviewed file reverts also bind the destination version,
 * as does every row whose plan recorded one. */
export function publishContentItemIdempotencyKey(input: {
  workspaceId: string;
  sourcePrincipalId: string;
  entity: PackedEntity;
  destinationVersion?: number | null | undefined;
  /** Prior successful sync for an entity that is being created again. */
  creationGeneration?: string | undefined;
  sourceReplacement?: PublishContentOutcomeRow["sourceReplacement"];
}, _optional = {}): string {
  const exactVersion = JSON.stringify([
    input.workspaceId,
    input.sourcePrincipalId,
    input.entity.entityType,
    input.entity.id,
    input.entity.schemaVersion,
    input.entity.hashVersion,
    input.entity.contentHash,
  ]);
  // Preserve the destination component of the key for plans without a snapshot.
  const destination = input.destinationVersion;
  const destinationSuffix = destination === undefined ? "" : `:destination:${destination ?? "absent"}`;
  const creationSuffix = input.creationGeneration === undefined ? "" : `:creation:${input.creationGeneration}`;
  return `publish-content:v1:${createHash("sha256").update(exactVersion).digest("hex")}` +
    (input.sourceReplacement ? `:${input.sourceReplacement.version}` : destinationSuffix + creationSuffix);
}
