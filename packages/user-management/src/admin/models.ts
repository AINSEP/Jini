export type { RoleRecord, PolicyRecord, PolicyPermissionRecord } from '@jini-ai/core/contracts/site/user-management';

/** Safe administration projections: credentials and session tokens never enter snapshots. */
export interface AdminAccount {
  id: string;
  username: string;
}
export interface AdminOperator {
  principalId: string;
  workspaceId: string;
  username: string;
  email?: string | undefined;
  status: 'active' | 'disabled';
  createdAt: string;
  lastLoginAt?: string | undefined;
  roleIds: readonly string[];
  policyIds: readonly string[];
}
export interface AdminMember {
  id: string;
  workspaceId: string;
  email: string;
  name?: string | undefined;
  status: 'pending' | 'active' | 'disabled';
  emailVerifiedAt?: string | undefined;
  createdAt: string;
  updatedAt: string;
  version: number;
}
export interface CallerInfo {
  user: AdminAccount;
  effectivePermissions?: readonly string[];
  canManageUserTrash?: boolean;
}
export type UserAction = 'email' | 'grants' | 'disable' | 'enable' | 'reset' | 'delete';
export interface MemberRowState {
  readonly disabling: boolean; readonly resending: boolean;
  readonly error: string | null; readonly notice: string | null;
}
export interface MembersState {
  readonly members: readonly AdminMember[] | null; readonly error: string | null;
  readonly nextCursor: string | null;
  readonly rows: Readonly<Record<string, MemberRowState>>;
  readonly expandedId: string | null; readonly detailById: Readonly<Record<string, AdminMember>>;
  readonly detailError: string | null; readonly detailLoadingId: string | null;
  readonly pending: AdminMember | null; readonly confirming: boolean;
}
export interface AuthState {
  readonly username: string; readonly password: string;
  readonly error: string | null; readonly busy: boolean;
}
