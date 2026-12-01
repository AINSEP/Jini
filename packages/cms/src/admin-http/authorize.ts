import type { JsonRouteAuthorize } from "@jini-ai/core/contracts/server";

/** Keep the missing-port diagnostic local to each route while failing closed before any work. */
export function requireAdminAuthorize(
  { authorize, message }: { authorize: JsonRouteAuthorize | undefined; message: string },
  _optional: Record<string, never> = {},
): JsonRouteAuthorize {
  if (!authorize) throw new Error(message);
  return authorize;
}
