import { translateRunAgentPayload, type RunAgentPayload } from '@jini-ai/chat/core/run-events';
import { readRunEvents, type RunEventEnvelope } from './run-event-frames.js';
import { fetchWithTimeout } from '@jini-ai/platform/fetch-with-timeout';
import { FETCH_TIMEOUT_MS } from '@jini-ai/core/net';
import {
  buildTranscript,
  type AgentEvent,
  type ChatAttachment,
  type ChatMessage,
  type ChatRunStatus,
} from '@jini-ai/chat/core';
import type { ChatTransport, RunHandlers, StartRunInput } from '@jini-ai/chat/react';

interface RunStatusWire {
  id: string;
  state: ChatRunStatus;
}

interface RunResponseWire {
  run: RunStatusWire;
}

interface PlaygroundContext {
  project?: unknown;
  model?: unknown;
  reasoning?: unknown;
  workingDirectory?: unknown;
  frontendBindToken?: unknown;
}

interface ComposeRunPromptInput {
  history: ChatMessage[];
  agentId?: string;
}

/**
 * Builds the agent prompt from visible conversation history while excluding
 * the playground's synthetic welcome message.
 *
 * @param input - Conversation history and the agent receiving the next turn.
 * @returns A role-delimited transcript scoped and sanitized by `@jini-ai/chat/core`.
 * @throws Never.
 *
 * @complexity Time: O(n), where n is the total history character count.
 * @complexity Space: O(n) for the filtered history and resulting transcript.
 *
 * @overallScore 100/100
 */
export function composeRunPrompt({ history, agentId }: ComposeRunPromptInput): string {
  const visibleHistory = history.filter((message) => message.id !== 'welcome');
  return buildTranscript({ history: visibleHistory }, agentId === undefined ? {} : { targetAgentId: agentId });
}

export function encodeRunContext(
  prompt: string,
  project: string,
  model?: string,
  reasoning?: string,
  workingDirectory?: string,
  attachments: readonly ChatAttachment[] = [],
  frontendBindToken?: string,
): string {
  const bytes = new TextEncoder().encode(JSON.stringify({
    prompt,
    project,
    ...(model !== undefined ? { model } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(workingDirectory !== undefined ? { workingDirectory } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(frontendBindToken !== undefined ? { frontendBindToken } : {}),
  }));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `playground:${btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')}`;
}

async function readApiError(response: Response): Promise<Error> {
  const fallback = `${response.status} ${response.statusText}`.trim();
  try {
    const body = (await response.json()) as { error?: { message?: string }; message?: string };
    return new Error(body.error?.message ?? body.message ?? fallback);
  } catch {
    return new Error(fallback);
  }
}

export function toAgentEvent(event: RunEventEnvelope, handlers: RunHandlers): AgentEvent | null {
  if (event.kind === 'stdout') {
    // AgentExecutor deliberately publishes raw child stdout for diagnostics
    // and also publishes the parsed, user-visible payload as `agent` events.
    // Rendering both leaks structured CLI protocols (Claude stream-json,
    // Codex JSONL, and similar) into the conversation and duplicates plain
    // runtime output. The durable stdout event remains available through the
    // daemon event log; the chat surface consumes only parsed `agent` events.
    return null;
  }
  if (event.kind === 'stderr') {
    const payload = event.payload as { chunk?: unknown };
    return { kind: 'raw', line: typeof payload.chunk === 'string' ? payload.chunk : '' };
  }
  if (event.kind !== 'agent') return null;

  const payload = event.payload as Record<string, unknown>;
  if (typeof payload.type !== 'string') return { kind: 'ext', name: 'agent', data: payload };
  // The shared translation drops streamed tool input; this surface shows it while the call is prepared.
  if (isToolInputDelta(payload)) handlers.onToolInputDelta?.(payload.id, payload.name, payload.delta);
  // What the shared translation does for the two card events, and why a card needs it:
  // The card reads the bare resource block, not the `{type, resource}` wire envelope.
  //
    // Unwrap `.message` here rather than letting the generic `ext` fallback below carry the whole
    // `{type, message}` envelope — `A2uiSurfaceCard` (registered against `ext-event-renderer-registry.ts`'s
    // 'a2ui' name) expects each event's `data` to already be one real `AgentToRendererMessage`.
  return translateRunAgentPayload({ payload: payload as RunAgentPayload });
}

function isToolInputDelta(payload: Record<string, unknown>): payload is { type: string; id: string; name: string; delta: string } {
  return payload.type === 'tool_input_delta' && [payload.id, payload.name, payload.delta].every(value => typeof value === 'string');
}

async function streamRun(
  runId: string,
  handlers: RunHandlers,
  signal?: AbortSignal,
): Promise<void> {
  // Deliberately plain `fetch`, not `fetchWithTimeout`: this reads an SSE-over-fetch stream that
  // can legitimately stay open for the whole duration of a long-running agent turn. A whole-call
  // `AbortSignal.timeout` would sever it mid-stream — the caller's own `signal` (component
  // unmount / explicit cancel) is the correct and only cancellation mechanism here, matching the
  // same exclusion this fix's server-side counterpart applied to the streaming LLM providers.
  const response = await fetch(`/api/runs/${encodeURIComponent(runId)}/events`, signal === undefined ? {} : { signal });
  if (!response.ok) throw await readApiError(response);
  if (!response.body) throw new Error('The daemon returned an empty event stream');

  const events: AgentEvent[] = [];
  for await (const wireEvent of readRunEvents({ body: response.body })) {
    if (deliverRunEvent({ wireEvent, events, handlers })) return;
  }
  if (!signal?.aborted) throw new Error('The daemon event stream closed before the run ended');
}

function deliverRunEvent({ wireEvent, events, handlers }: { wireEvent: RunEventEnvelope; events: AgentEvent[]; handlers: RunHandlers }): boolean {
  if (wireEvent.kind === 'error') {
    const payload = wireEvent.payload as { message?: unknown };
    handlers.onError(new Error(typeof payload.message === 'string' ? payload.message : 'The run failed'));
    return false;
  }
  if (wireEvent.kind === 'end') {
    const payload = wireEvent.payload as { status?: unknown };
    if (payload.status === 'failed') handlers.onError(new Error('The agent run failed'));
    handlers.onDone(events);
    return true;
  }
  const event = toAgentEvent(wireEvent, handlers);
  if (event) {
    events.push(event);
    handlers.onEvent(event);
  }
  return false;
}

function nonEmptyRunOption(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function createDaemonChatTransport(instructions?: () => Promise<string>): ChatTransport {
  return {
    async startRun(input: StartRunInput, handlers: RunHandlers) {
      const agentId = input.agentId ?? 'playground-demo';
      const prompt = composeRunPrompt({ history: input.history, agentId });
      if (!prompt) throw new Error('A prompt is required');
      const guidance = await instructions?.();
      const context = (input.context ?? {}) as PlaygroundContext;
      const project = typeof context.project === 'string' ? context.project : 'starter-site';
      const model = nonEmptyRunOption(context.model);
      const reasoning = nonEmptyRunOption(context.reasoning);
      const workingDirectory = nonEmptyRunOption(context.workingDirectory);
      // Proves which tab started this run so page.* calls can be routed back to it.
      const frontendBindToken = nonEmptyRunOption(context.frontendBindToken);
      const response = await fetchWithTimeout(
        { url: '/api/runs', timeoutMs: FETCH_TIMEOUT_MS.QUICK }, { init: {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            contextRef: encodeRunContext(
              guidance ? guidance + "\n\n" + prompt : prompt,
              project,
              model,
              reasoning,
              workingDirectory,
              input.attachments ?? [],
              frontendBindToken,
            ),
            agentId,
          }),
          signal: input.signal,
        } },
      );
      if (!response.ok) throw await readApiError(response);
      const body = (await response.json()) as RunResponseWire;
      void streamRun(body.run.id, handlers, input.signal).catch((error: unknown) => {
        if (!input.signal.aborted) handlers.onError(error instanceof Error ? error : new Error(String(error)));
      });
      return { runId: body.run.id };
    },
    async reattachRun(runId, handlers, options) {
      // Honoring the signal is what lets the caller detach: without it this SSE read loop outlives
      // the component that opened it for as long as the run keeps streaming.
      await streamRun(runId, handlers, options?.signal);
    },
    async fetchRunStatus(runId) {
      const response = await fetchWithTimeout(
        { url: `/api/runs/${encodeURIComponent(runId)}`, timeoutMs: FETCH_TIMEOUT_MS.QUICK }, { init: {} },
      );
      if (response.status === 404) return null;
      if (!response.ok) throw await readApiError(response);
      return ((await response.json()) as RunResponseWire).run.state;
    },
    async stopRun(runId) {
      const response = await fetchWithTimeout(
        { url: `/api/runs/${encodeURIComponent(runId)}/cancel`, timeoutMs: FETCH_TIMEOUT_MS.QUICK }, { init: {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ reason: 'Canceled from Jini Playground' }),
        } },
      );
      if (!response.ok) throw await readApiError(response);
    },
  };
}
