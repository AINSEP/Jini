import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { Request, Response, Express } from "express";
import type { Authorize, SettingsPermissions, SettingsService, SettingsChangeFeed, SettingsRepoPort, SettingsWriteFence, createCmsSettingsService } from "@jini-ai/core/settings";

export type PrincipalResolver = (required: { request: Request; response: Response }) =>
  Promise<{ id: string } | null> | { id: string } | null;
export interface Scheduler {
  /** Return an idempotent cancellation callback. */
  every(required: { intervalMs: number; callback: () => void }): () => void;
}
export interface SettingsRoutes {
  definitions: string; effective: string; raw: string; value: string; reset: string; events: string;
  workspaceParam: string;
}
export interface SettingsHttpRequired {
  app: Pick<Express, "get" | "post" | "put" | "delete">;
  workspaceId: string;
  ready: Promise<void>;
  service: SettingsService & Pick<ReturnType<typeof createCmsSettingsService>, "definitions">;
  changeFeed: SettingsChangeFeed;
  principalResolver: PrincipalResolver;
  authorize: Authorize;
  scheduler: Scheduler;
  routes: SettingsRoutes;
  permissions: SettingsPermissions;
}
export interface SettingsHttpOptions {
  pollIntervalMs?: number;
  keepaliveIntervalMs?: number;
  reauthorizeIntervalMs?: number;
  revisionPageSize?: number;
  /** Owns incidents when supplied. The legacy diagnostic hook remains available to older bindings. */
  reporter?: Pick<ErrorReporter, "record">;
  onError?: (required: { operation: string; error: unknown; requestId?: string }) => void;
  /** Namespaces generic writes may not reach, checked through aliases in `repo`. Omitted, nothing is fenced. */
  writeFence?: SettingsWriteFence & { repo: SettingsRepoPort };
}
