/** CMS permission checking preserves the CMS command denial contract. Generic registration wiring lives in the kernel. */
export { requireToolPermission, adaptLegacyAuthorize } from "@jini-ai/core/tool-permissions";
export type { RequireToolPermissionRequired, RequireToolPermissionOptional } from "@jini-ai/core";
export type { AuthorizationPort, AuthorizationRequired, AuthorizationOptional } from '@jini-ai/core/tool-permissions';
