/** Canonical entity address for planner baselines, browser selections and re-planning.
 * Keep this leaf free of server dependencies so both sides construct the same `${type}:${id}` key.
 */
export function entityKey({ entityType, entityId }: { entityType: string; entityId: string }, _optional = {}): string {
  return `${entityType}:${entityId}`;
}

