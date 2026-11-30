import { redactSecrets, ToolInputError } from '@jini-ai/core';
import type { previewAgentPluginEnableAccess } from './enable-access.js';

/** Only sources with a displayed access change require a write; metadata-only sources may no-op. */
export function approvedPluginGrantIds({ accessKey }: { accessKey: string | undefined }): readonly string[] {
  if (accessKey === undefined) return [];
  const sources = JSON.parse(accessKey) as Awaited<ReturnType<typeof previewAgentPluginEnableAccess>>['snapshots'];
  return sources.filter(source => source.grant !== null).map(source => source.connectionId);
}

/** Background healing may skip an unavailable row; an explicit card must report the lost grant. */
export function assertApprovedPluginGrantAvailable({ accessKey, connectionId, available }: {
  accessKey: string | undefined; connectionId: string; available: boolean;
}): void {
  if (available || !approvedPluginGrantIds({ accessKey }).includes(connectionId)) return;
  throw new ToolInputError({ message: redactSecrets({ input:
    `The approved tool access for '${connectionId}' is no longer available. Review and approve the plugin again.`,
  }) });
}
