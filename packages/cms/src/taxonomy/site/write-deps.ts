import type { AuthorizeFn, OutboxPort } from "@jini-ai/core/contracts/events";
import type { Clock } from "@jini-ai/core/primitives";
import { toTaxonomyOutbox } from "../repo.memory.js";

/** Callers check their own publish prerequisites before assembling this shared write context. */
export function taxonomyWriteDeps<P>({ ports, deps, gateway }: {
  ports: P;
  deps: { workspaceId: string; clock: Clock; idGen: { newId(): string } };
  gateway: { authorize: AuthorizeFn; outbox: OutboxPort };
}) {
  const { workspaceId, clock, idGen } = deps;
  return {
    ...ports, clock, idGen, workspaceId,
    authorize: (params: { principalId: string; permission: string }) => gateway.authorize({ ...params, workspaceId }),
    outbox: toTaxonomyOutbox({ outbox: gateway.outbox, clock, idGen, workspaceId }),
  };
}
