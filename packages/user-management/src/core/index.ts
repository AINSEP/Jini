/** Universal identity records, errors, ports, and permission vocabulary. */
// Consumers use this public entry for universal contracts rather than deep imports. Keeping the
// concrete hasher behind the server entry prevents a native binary from becoming a prerequisite
// for importing identity types or permission vocabulary; PasswordHasherPort is the shared contract.
export * from "./errors.js";
export type {
  PrincipalKind,
  PrincipalStatus,
  PrincipalRecord,
  UserRecord,
  SessionRecord,
  RoleRecord,
  PolicyRecord,
  PolicyPermissionRecord,
  RolePolicyRecord,
  PrincipalRoleRecord,
  PrincipalPolicyRecord,
  PrincipalRepoPort,
  UserRepoPort,
  SessionRepoPort,
  RoleRepoPort,
  PolicyRepoPort,
  PolicyPermissionRepoPort,
  RolePolicyRepoPort,
  PrincipalRoleRepoPort,
  PrincipalPolicyRepoPort,
  IdentityTransactionPort,
  IdentityRepos,
  PasswordHasherPort,
} from "@jini-ai/core/contracts/site/user-management";
export type { PasskeyOptions } from "@jini-ai/core/contracts/site/user-management-react";
export type { SessionTokenPort, UsernameChangePort } from "@jini-ai/core/contracts/site/user-management-server";
export * from "./permissions.js";
export * from "./principal-kind-policy.js";
