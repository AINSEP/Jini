import type { UUID } from "@jini-ai/core/primitives";

/** Stable sealing context for a server within a workspace. */
export function ownerKeyOf(
  { workspaceId, serverId }: { workspaceId: UUID; serverId: string },
  _optional: Record<string, never> = {},
): string {
  return `${workspaceId}:${serverId}`;
}
