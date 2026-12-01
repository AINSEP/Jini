import type { VisitorToolView as WireVisitorToolView, VisitorToolsView as WireVisitorToolsView } from "@jini-ai/core/contracts/site/api-ai-assistant-api-types";
import type { AdminHttp } from "./admin-http/request.js";
import type { AdminHttpError } from "@jini-ai/core/admin-runtime";

export type VisitorToolMode = import("@jini-ai/core/contracts/site/api-ai-assistant-api-types").VisitorToolMode;
export type VisitorToolLimits = import("@jini-ai/core/contracts/site/api-ai-assistant-api-types").VisitorToolLimits;
/** This public client contract keeps returnedFields mutable, unlike the wire view. */
export type VisitorToolView = Omit<WireVisitorToolView, "publication"> & {
  publication?: Omit<NonNullable<WireVisitorToolView["publication"]>, "returnedFields"> & { returnedFields: string[] };
};
export type VisitorToolsView = Omit<WireVisitorToolsView, "tools"> & { tools: VisitorToolView[] };
export type VisitorToolConfigureInput = import("@jini-ai/core/contracts/site/api-ai-assistant-api-types").VisitorToolConfigureInput;
export interface VisitorToolsPort {
  list(required: Record<string, never>, optional?: Record<string, never>): Promise<VisitorToolsView>;
  configure(required: VisitorToolConfigureInput, optional?: Record<string, never>): Promise<VisitorToolsView>;
}

/** HTTP 409 code: someone else saved first; reload, never auto-retry. */
export const VISITOR_TOOLS_CONFLICT_CODE = "VISITOR_TOOLS_REVISION_CONFLICT";
/** Settings-ledger namespace the policy is stored under; the shared settings feed names it on change. */
export const VISITOR_TOOLS_NAMESPACE = "site.assistant";

/** The one host request operation the port sends through: its authenticated admin request. */
export type AdminRequestOps = Pick<AdminHttp<AdminHttpError, string, string>, "authenticatedAdminRequest">;

/**
 * Thin host adapter over the shared authenticated request (session, error and reconnect boundary).
 * The host injects its bound request operations and its workspace id; a host binds once.
 *
 * @complexity Time/space: O(1) to build; each call is one request.
 */
export function createVisitorToolsPort(
  { http, workspaceId }: { http: AdminRequestOps; workspaceId: string },
  _optional: Record<string, never> = {},
): VisitorToolsPort {
  const path = `/workspaces/${workspaceId}/assistant/visitor-tools`;
  return {
    list: async () => (await http.authenticatedAdminRequest<{ data: VisitorToolsView }>({ path, method: "GET" })).data,
    configure: async (body, _optional = {}) => (await http.authenticatedAdminRequest<{ data: VisitorToolsView }>({ path, method: "PUT", body })).data,
  };
}
