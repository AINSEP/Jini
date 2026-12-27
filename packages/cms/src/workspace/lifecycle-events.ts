import type { OutboxPort, TransactionalRepoPort } from "@jini-ai/core/contracts/events";
import { nowIso, type Clock, type IdGenerator } from "@jini-ai/core/primitives";
import type { WorkspaceRecord } from "./create.js";

/** The repository and outbox must both enlist in this transaction. */
export interface WorkspaceLifecycleEvents {
  readonly outbox: Pick<OutboxPort, "enqueue">;
  readonly transaction: TransactionalRepoPort["transaction"];
  readonly clock: Clock;
  readonly idGen: IdGenerator;
}

/** Enqueue inside the write transaction so a refusal or rollback cannot publish a change. */
export async function enqueueWorkspaceLifecycleEvent(
  { events, name, workspace, previous }: {
    events: WorkspaceLifecycleEvents;
    name: "workspace.renamed" | "workspace.deleted";
    workspace: WorkspaceRecord;
    previous?: WorkspaceRecord;
  },
  _optional = {},
): Promise<void> {
  const { id, name: workspaceName, slug } = workspace;
  await events.outbox.enqueue({
    id: events.idGen.newId(), name, occurredAt: nowIso({ clock: events.clock }),
    aggregateId: id, workspaceId: id,
    payload: {
      workspaceId: id, name: workspaceName, slug,
      ...(previous ? { previousName: previous.name, previousSlug: previous.slug } : {}),
    },
  });
}
