import { stripVTControlCharacters } from 'node:util';
import type { McpBridgeProbeResult } from './agent-executor/mcp-bridge-probe.js';
import type { RunLifecycle } from './run-lifecycle.js';
import { sliceWholeChars } from './tool-result-diagnostics.js';

type RunFrame = Parameters<Parameters<RunLifecycle['stream']>[0]['onEvent']>[0];
type RunLogInput =
  | { kind: 'end'; runId: string; payload: Extract<RunFrame, { kind: 'end' }>['payload'];
      agentId: string; conversationId: string; resumeAttempted: boolean }
  | { kind: 'error'; runId: string; payload: Extract<RunFrame, { kind: 'error' }>['payload'] }
  | { kind: 'probe'; result: McpBridgeProbeResult };

function stderrSuffix(tail: unknown, separator: string): string {
  // Details can carry arbitrary JSON. Only a nonempty string belongs in the line.
  return typeof tail === 'string' && tail.length > 0 ? separator + tail : '';
}

function formatEnd({ runId, payload, agentId, conversationId, resumeAttempted }: Extract<RunLogInput, { kind: 'end' }>): string {
  return `run ${runId} ended: ${payload.status ?? 'unknown'} (code=${payload.code ?? 'none'}, signal=${payload.signal ?? 'none'}, resumable=${payload.resumable ?? false}, agent=${agentId}, conversation=${conversationId}, resumeAttempted=${resumeAttempted})`;
}

function formatError({ runId, payload }: Extract<RunLogInput, { kind: 'error' }>, includeStderr: boolean): string {
  // Read diagnostic details only when the host opts into stderr.
  const details = includeStderr ? payload.error?.details : undefined;
  // Protocol details may also be primitives, which have no diagnostic fields.
  const tail = details !== null && typeof details === 'object' && 'stderrTail' in details
    ? details.stderrTail : undefined;
  return `run ${runId} error: ${payload.error?.code ?? 'unknown'}: ${payload.message}${stderrSuffix(tail, ' | ')}`;
}

function assembleLine(entry: RunLogInput, includeStderr: boolean): string {
  if (entry.kind === 'end') return formatEnd(entry);
  if (entry.kind === 'error') return formatError(entry, includeStderr);

  const { result } = entry;
  // The successful probe reports latency and leaves stderr out.
  if (result.ok) return `bridge preflight ok (${result.elapsedMs}ms)`;
  // Failed probes also require explicit opt-in to show their diagnostic tail.
  const tail = includeStderr ? result.stderrTail : undefined;
  return `bridge preflight FAILED (exit=${result.exitCode}, signal=${result.signal})${stderrSuffix(tail, ': ')}`;
}

/** Format a single diagnostic line for a host to log. */
export function formatRunLogLine(
  { entry, redact }: { entry: RunLogInput; redact: (input: { text: string }) => string },
  { includeStderr = false }: { includeStderr?: boolean } = {},
): string {
  const text = assembleLine(entry, includeStderr);
  try {
    // Redact before folding or truncating so the redactor sees complete multiline credentials.
    const clean = stripVTControlCharacters(redact({ text }))
      .replace(/\r\n|[\r\n\u0085\u2028\u2029]/g, ' | ')
      .replace(/\p{Cc}/gu, '');
    return sliceWholeChars(clean, 2048);
  } catch {
    // A redactor failure must not expose the original line or the redactor's error.
    return '[redacted]';
  }
}
