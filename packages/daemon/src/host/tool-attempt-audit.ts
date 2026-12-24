import type { ToolExecutionResult, ToolExecutor } from '../tool-executor-types.js';
import type { ToolCatalogQuery } from '../http/tool-catalog.js';
import {
  withToolAttemptAudit, withToolCatalogAudit,
  type ToolAuditDependencies, type ToolCatalogAuditIdentity,
} from '../core/tool-audit.js';

/** Hosts own storage, IDs, timestamps, error-ID extraction and failure reporting.
 * Audit is diagnostic evidence, never an effect receipt or an authorization gate. */
export interface HostToolAttemptAudit extends ToolAuditDependencies {
  readonly readErrorId: (required: { result: ToolExecutionResult }) => string | undefined;
  readonly onSinkError: (error: unknown) => void;
}

export type RunToolAttemptAudit = HostToolAttemptAudit & { readonly workspaceId: string };

/** Wrap the final scoped executor, so local/remote calls and scope refusals get one attempt. */
export function auditRunExecutor({ inner, audit }: {
  inner: ToolExecutor; audit: RunToolAttemptAudit | undefined;
}): ToolExecutor {
  return audit ? withToolAttemptAudit({ ...audit, inner }, { onSinkError: audit.onSinkError }) : inner;
}

/** Wrap only the published catalog; snapshot construction must never fabricate discovery calls. */
export function auditRunCatalog({ catalog, audit, runId, principalId }: {
  catalog: ToolCatalogQuery | undefined; audit: RunToolAttemptAudit | undefined;
  runId: string; principalId: string;
}): ToolCatalogQuery | undefined {
  if (!catalog || !audit) return catalog;
  const identity: ToolCatalogAuditIdentity = { workspaceId: audit.workspaceId, runId, principalId };
  const audited = withToolCatalogAudit({ ...audit, catalog, identity,
    searchToolId: 'search_tools', describeToolId: 'describe_tool',
  }, { onSinkError: audit.onSinkError });
  // The startup batch adds no attempt, because no model asked for it. The audit wrapper passes a
  // catalog's own start-up lookup through; a catalog without one is read through `describe`.
  return audited.describeForStartup ? audited : { ...audited, describeForStartup: (required, optional) => catalog.describe(required, optional) };
}
