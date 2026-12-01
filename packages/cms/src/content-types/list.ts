import type { ContentTypeRecord } from "./types.js";

/** Narrow workspace-listing boundary shared by memory and SQL repositories. */
export interface ContentTypeListPort {
  /** Every content type registered for `workspaceId`, in no particular guaranteed order (the
   * route layer is free to sort for display; the original design does not specify a canonical list order). */
  listByWorkspace(params: { workspaceId: string }): Promise<ContentTypeRecord[]>;
}
