import { bindKernelUserTrashAdapter } from "./kernel-user-trash-store.js";

export const USER_ENTITY_TYPE = "user";
export type UserTrashAdapterDeps = Parameters<ReturnType<typeof bindKernelUserTrashAdapter>>[0];

/**
 * Builds the SQL user adapter over the host's existing kernel. Resolving the kernel must stay
 * lazy: constructing an adapter must not open a host database before its first operation.
 * All account policy, event serialization, purge, identifiers and time come from the host.
 */
export function createUserTrashAdapter(
  required: UserTrashAdapterDeps,
  { entityType = USER_ENTITY_TYPE }: { entityType?: string } = {},
) {
  return bindKernelUserTrashAdapter({ kernelFor: ({ store }) => () => store, entityType })(required);
}
