import type { ToolGapReadPort } from '@jini-ai/core/contracts/site/assistant-host-ports';
import type { ToolAttemptEvent, ToolGapEntry } from '@jini-ai/core/contracts/site/daemon-tool-audit';

export interface ActivityEvent extends Pick<ToolAttemptEvent, 'attemptId' | 'at' | 'principalId' | 'toolId'> {
  phase: ToolAttemptEvent['phase'] | ToolGapEntry['type'];
}

export type ActivityReader = () => Promise<readonly ActivityEvent[]>;

export interface ToolGapActivityReaderOptions {
  reader: ToolGapReadPort;
  workspaceId: string;
  principalId: string;
  limit?: number;
}

/** Bind either audit reader implementation through the workspace/principal scope it already uses. */
export function createToolGapActivityReader({ reader, workspaceId, principalId, limit }: ToolGapActivityReaderOptions): ActivityReader {
  return async () => {
    const entries = await reader.list({ workspaceId, principalId }, limit === undefined ? {} : { limit });
    return entries.map(entry => ({
      attemptId: entry.id,
      at: entry.at,
      toolId: entry.toolUsed,
      // The reader filters by principal; its redacted entries omit that identifier.
      principalId,
      phase: entry.type,
    }));
  };
}
