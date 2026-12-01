import type { WidgetWriteServiceDeps } from "./write-service.js";
import type { WidgetHostPorts } from "./host-ports.js";
import { PRE_AUTHORIZED } from "./authorize-helper.js";

type EntryWriteDeps = Pick<WidgetWriteServiceDeps, "entryRepo" | "contentTypeRepo" | "clock" | "ids" | "outbox"> & {
  host: Pick<WidgetHostPorts, "entries">;
};

/** Bridge the full domain outbox into the entries port; forwarding it raw loses event ids in SQL.
 * Reference extraction stays with each caller so it still runs inside the entry transaction. */
export function entriesWriteDeps({ deps, workspaceId }: { deps: EntryWriteDeps; workspaceId: string }) {
  return {
    entryRepo: deps.entryRepo,
    contentTypeRepo: deps.contentTypeRepo,
    clock: deps.clock,
    ids: deps.ids,
    authorize: PRE_AUTHORIZED,
    outbox: deps.host.entries.toEntryOutbox({ outbox: deps.outbox, clock: deps.clock, idGen: deps.ids, workspaceId }),
  };
}
