import { redactSecrets } from '@jini-ai/core/redaction';
import type { RunAgentPayload, RunEndPayload, RunProtocolEvent } from '@jini-ai/protocol';

type Summary = NonNullable<RunEndPayload['timing']>;
const MAX_TOOLS = 64;

export function createRunTiming(startedAt: number) {
  const pending = new Map<string, { at: number; name: string }>();
  const tools: Summary['tools'][number][] = [];
  const approvals = new Set<string>();
  let firstTokenAt: number | undefined;
  let toolsTruncated = false;
  let approvalStartedAt: number | undefined;
  let approvalWaitMs: number | undefined;

  function startTool(event: Extract<RunAgentPayload, { type: 'tool_use' }>, at: number, exactSecrets: readonly string[] | undefined): void {
    if (event.delegatedToolUseId !== undefined || pending.has(event.id)) return;
    if (pending.size + tools.length >= MAX_TOOLS) {
      toolsTruncated = true;
      return;
    }
    const name = exactSecrets === undefined ? '' : redactSecrets({ input: event.name }, { exactSecrets }).slice(0, 96);
    pending.set(event.id, { at, name });
  }

  function finishTool(event: Extract<RunAgentPayload, { type: 'tool_result' }>, at: number): void {
    const started = pending.get(event.toolUseId);
    if (started === undefined) return;
    pending.delete(event.toolUseId);
    if (event.delegatedToolUseId !== undefined) return;
    tools.push({ name: started.name, durationMs: Math.max(0, at - started.at) });
  }

  function observe(event: RunProtocolEvent, readSecrets?: () => readonly string[] | undefined): void {
    if (event.kind !== 'agent') return;
    const { payload, ts } = event;
    if (payload.type === 'text_delta' && payload.delta.length > 0) firstTokenAt ??= ts;
    if (payload.type === 'tool_use') startTool(payload, ts, readSecrets === undefined ? [] : readSecrets());
    if (payload.type === 'tool_result') finishTool(payload, ts);
  }

  // Concurrent confirmations occupy one wall-clock interval for the run.
  function approval({ id, pending }: { id: string; pending: boolean }): void {
    if (pending) {
      approvals.add(id);
      approvalStartedAt ??= Date.now();
      return;
    }
    if (!approvals.delete(id) || approvals.size > 0 || approvalStartedAt === undefined) return;
    approvalWaitMs = (approvalWaitMs ?? 0) + Math.max(0, Date.now() - approvalStartedAt);
    approvalStartedAt = undefined;
  }

  function finish(now: number): Summary {
    const waiting = approvalStartedAt === undefined ? approvalWaitMs : (approvalWaitMs ?? 0) + Math.max(0, now - approvalStartedAt);
    return {
      startedAt, tools: [...tools],
      ...(firstTokenAt === undefined ? {} : { firstTokenAt }),
      ...(waiting === undefined ? {} : { approvalWaitMs: waiting }),
      ...(toolsTruncated ? { toolsTruncated: true } : {}),
    };
  }
  return { observe, approval, finish };
}
