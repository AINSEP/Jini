import { createHash } from 'node:crypto';
import type { AiTraceToolCall } from '@jini-ai/core/contracts/ai-trace';
import type { AiTraceRowSettings } from './ai-trace-rows.js';
import { errorFactStatements } from './error-facts.js';
import { errorStatement } from './observability-rows.js';
import type { Statement } from './statements.js';

type Settings = AiTraceRowSettings & { readonly launchId: string | null };

function standaloneFailure(event: AiTraceToolCall): boolean {
  // The bridge already reports its own errors. A correlated CLI result is a second view of it.
  return event.isError && event.bridgeToolUseId === undefined && event.delegatedToolUseId === undefined;
}

export function toolFailureStatements({ event, settings }: { event: AiTraceToolCall; settings: Settings }): readonly Statement[] {
  if (!standaloneFailure(event)) return [];
  const operation = 'tool.failure';
  const type = 'ToolFailure';
  const code = event.errorClass ?? 'execution';
  const key = JSON.stringify([event.traceId, event.toolCallId]);
  const errorId = `tool.failure:${createHash('sha256').update(key).digest('hex')}`;
  const occurredAt = event.endedAt ?? event.startedAt;
  const message = (settings.errorText === 'redacted' ? event.errorText : undefined) ?? `${type} [${code}]`;
  return [
    errorStatement({ input: { errorId, operation, code, message, traceId: event.traceId, occurredAt, level: 'error' }, settings }),
    ...errorFactStatements({
      errorId, synthetic: false, origin: 'ai', occurredAt, tags: settings.tags, launchId: settings.launchId,
      facts: { type, code, operation, locations: [] },
    }),
  ];
}
