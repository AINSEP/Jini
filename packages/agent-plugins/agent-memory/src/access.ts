import type { MemoryAccess, MemoryVisibility } from './index.js';
import { appScope, authorId, invalid } from './validation.js';

export const ACCESS_SQL = "(visibility = 'shared' OR user_id = ?) AND (? IS NULL OR app_id IS NULL OR app_id = ?)";
export const QUALIFIED_ACCESS_SQL = "(n.visibility = 'shared' OR n.user_id = ?) AND (? IS NULL OR n.app_id IS NULL OR n.app_id = ?)";

export function accessValues({ userId = null, appId = null }: MemoryAccess = {}): [string | null, string | null, string | null] {
  const app = appScope(appId);
  return [userId === null ? null : authorId(userId), app, app];
}

export function visibilityOf(value: unknown, userId: string | null, creating: boolean): MemoryVisibility | null {
  if (value === undefined) return creating ? (userId ? 'private' : 'shared') : null;
  if (value === 'shared') return value;
  if (value !== 'private') return invalid('visibility must be private or shared.');
  if (!userId) return invalid('Private memory requires a user ID from the host.');
  return value;
}
