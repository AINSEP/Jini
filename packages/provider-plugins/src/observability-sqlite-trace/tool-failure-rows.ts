import { createHash } from 'node:crypto';
import type { AiTraceToolCall } from '@jini-ai/core/contracts/ai-trace';
import { isIncidentId, UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';
import { exportSafeModel } from '@jini-ai/core/redaction';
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
  const hint = event.errorId;
  const echoedId = hint !== UNAVAILABLE_ERROR_ID && isIncidentId(hint) ? hint : undefined;
  const echoed = echoedId !== undefined;
  const errorId = echoedId ?? `tool.failure:${createHash('sha256').update(key).digest('hex')}`;
  const occurredAt = event.endedAt ?? event.startedAt;
  const message = (settings.errorText === 'redacted' ? event.errorText : undefined) ?? `${type} [${code}]`;
  const tool = exportSafeModel(event.name, { exactSecrets: settings.secrets });
  const row = errorStatement({ input: {
    errorId, operation, code, message, traceId: event.traceId, occurredAt, level: 'error',
    synthetic: echoed, keepExisting: echoed, attributes: tool === undefined ? undefined : { 'tool.id': tool },
  }, settings });
  const facts = errorFactStatements({
    errorId, synthetic: echoed, keepExisting: echoed, origin: 'ai', occurredAt, tags: settings.tags, launchId: settings.launchId,
    facts: { type, code, operation, locations: [] },
  });
  // An echoed receipt can supply a placeholder, which the actual incident can replace. An echo
  // arriving after the incident has been saved must leave both the incident and its facts alone.
  return echoed ? [...facts, row] : [row, ...facts];
}
