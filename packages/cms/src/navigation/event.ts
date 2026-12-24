import { nowIso } from "@jini-ai/core/primitives";
import type { Clock, IdGenerator, UUID } from "@jini-ai/core/primitives";
import type { DomainEvent, MutationActor } from "@jini-ai/core/contracts/events";

/** Build the shared envelope without enqueueing: import buffers events until its writes finish. */
export function buildNavigationEvent({ deps, name, workspaceId, aggregateId, payload, actor }: {
  deps: { idGen: IdGenerator; clock: Clock };
  name: string;
  workspaceId: UUID;
  aggregateId: UUID;
  payload: Record<string, unknown>;
  actor?: MutationActor | undefined;
}): DomainEvent {
  return {
    id: deps.idGen.newId(),
    name,
    occurredAt: nowIso({ clock: deps.clock }),
    aggregateId,
    workspaceId,
    payload,
    ...(actor ? { actorId: actor.id, actor } : {}),
  };
}
