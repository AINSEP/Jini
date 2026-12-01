import type { RegionAreaServiceDeps } from "./region-area-service.js";
import { PRE_AUTHORIZED } from "./authorize-helper.js";

/** Adapt the full event outbox before entry writes: passing it raw loses required event IDs.
 * Reference extraction stays with each service so it runs in the entry write transaction.
 */
export function entriesWriteDeps(
  { deps, workspaceId }: { deps: Pick<RegionAreaServiceDeps, "host" | "entryRepo" | "contentTypeRepo" | "clock" | "ids" | "outbox">; workspaceId: string },
  _optional: Record<string, never> = {},
) {
  return {
    entryRepo: deps.entryRepo,
    contentTypeRepo: deps.contentTypeRepo,
    clock: deps.clock,
    ids: deps.ids,
    authorize: PRE_AUTHORIZED,
    outbox: deps.host.entries.toEntryOutbox({ outbox: deps.outbox, clock: deps.clock, idGen: deps.ids, workspaceId }),
  };
}
