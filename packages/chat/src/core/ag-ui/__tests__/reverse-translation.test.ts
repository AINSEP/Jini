import { describe, expect, it } from "vitest";
import { EventType, type ToolCallArgsEvent, type ToolCallEndEvent, type ToolCallStartEvent } from "@ag-ui/core";
import { closeAgUiRun, createAgUiTranslationState, translateAgentEventToAgUi, type AgUiEvent } from "../event-projection.js";
import { createAgUiToAgentTranslationState, translateAgUiEventToAgentEvent } from "../event-reduction.js";
import { assistantContentFromEvents } from '../../assistant-content.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

const NAMES = { usage: "jini.usage", status: "jini.status", extensionPrefix: "jini.ext." };
const forward = () => createAgUiTranslationState({ ids: { next: ({ prefix, ordinal }) => `${prefix}-${ordinal}` }, customEventNames: NAMES });
const reverse = () => createAgUiToAgentTranslationState({ customEventNames: NAMES });
const back = (events: AgUiEvent[], state = reverse()) => events.flatMap(event => translateAgUiEventToAgentEvent({ event, state }));

describe("AG-UI → AgentEvent translation", () => {
  it("round-trips every agent event kind through the AG-UI wire shape", () => {
    const state = forward();
    const events: AgentEvent[] = [
      { kind: "thinking", text: "plan" },
      { kind: "text", text: "Hello" },
      { kind: "thinking", text: "again" },
      { kind: "tool_use", id: "t1", name: "search", input: { q: "x" } },
      { kind: "tool_use", id: "t2", name: "noop" } as AgentEvent,
      { kind: "tool_result", toolUseId: "t1", content: "found", isError: false },
      { kind: "usage", inputTokens: 1, outputTokens: 2 } as AgentEvent,
      { kind: "status", label: "working" } as AgentEvent,
      { kind: "raw", line: "raw line" },
      { kind: "ext", name: "chart", data: { n: 1 } },
    ];
    const wire = [...events.flatMap(event => translateAgentEventToAgUi({ event, state })), ...closeAgUiRun({ state })];
    expect(back(wire)).toEqual([
      { kind: "thinking", text: "plan" },
      { kind: 'status', code: 'step_start', label: '', data: { messageId: 'msg-2' } },
      { kind: "text", text: "Hello" },
      { kind: "thinking", text: "again" },
      { kind: "tool_use", id: "t1", name: "search", input: { q: "x" } },
      { kind: "tool_use", id: "t2", name: "noop", input: {} },
      { kind: "tool_result", toolUseId: "t1", content: "found", isError: false },
      events[6], events[7],
      { kind: "raw", line: "raw line" },
      { kind: "ext", name: "chart", data: { n: 1 } },
    ]);
  });

  it("keeps a malformed args buffer as raw text and an empty one as {}", () => {
    const wire: AgUiEvent[] = [
      { type: EventType.TOOL_CALL_START, toolCallId: "a", toolCallName: "write" },
      { type: EventType.TOOL_CALL_ARGS, toolCallId: "a", delta: "{\"pa" },
      { type: EventType.TOOL_CALL_END, toolCallId: "a" },
      { type: EventType.TOOL_CALL_START, toolCallId: "b", toolCallName: "ping" },
      { type: EventType.TOOL_CALL_END, toolCallId: "b" },
    ];
    expect(back(wire)).toEqual([
      { kind: "tool_use", id: "a", name: "write", input: "{\"pa" },
      { kind: "tool_use", id: "b", name: "ping", input: {} },
    ]);
  });

  it("ignores args or an end for a call that never started", () => {
    const state = reverse();
    expect(back([{ type: EventType.TOOL_CALL_ARGS, toolCallId: "ghost", delta: "{}" }, { type: EventType.TOOL_CALL_END, toolCallId: "ghost" }], state)).toEqual([]);
    expect(state.toolCalls.size).toBe(0);
  });

  it("maps a foreign custom event to an ext event under its own name and stringifies raw payloads", () => {
    expect(back([
      { type: EventType.CUSTOM, name: "vendor.thing", value: 3 },
      { type: EventType.RAW, event: { a: 1 } },
      { type: EventType.RAW, event: null },
      { type: EventType.TEXT_MESSAGE_START, messageId: "m", role: "assistant" },
    ])).toEqual([
      { kind: "ext", name: "vendor.thing", data: 3 },
      { kind: "raw", line: "{\"a\":1}" },
      { kind: "raw", line: "" },
      { kind: 'status', code: 'step_start', label: '', data: { messageId: 'm' } },
    ]);
  });

  it('preserves separate assistant messages as paragraphs and joins deltas only within one message', () => {
    const events = back([
      { type: EventType.TEXT_MESSAGE_START, messageId: 'first', role: 'assistant' },
      { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'first', delta: 'Retry.' },
      { type: EventType.TEXT_MESSAGE_END, messageId: 'first' },
      { type: EventType.TEXT_MESSAGE_START, messageId: 'second', role: 'assistant' },
      { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'second', delta: 'I ne' },
      { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'second', delta: 'ed context.' },
    ]);
    expect(assistantContentFromEvents({ events })).toBe('Retry.\n\nI need context.');
  });

  it("refuses an agent event kind it does not know, naming it", () => {
    expect(() => translateAgentEventToAgUi({ event: { kind: "mystery" } as unknown as AgentEvent, state: forward() }))
      .toThrow('translateAgentEventToAgUi: unhandled AgentEvent.kind {"kind":"mystery"}');
  });
});

it("filtered or oversized tool calls never produce a chat event", () => {
  const bounded = createAgUiToAgentTranslationState({ customEventNames: NAMES }, {
    acceptToolCall: ({ toolCallName }) => toolCallName === "page",
    maxToolArgsChars: 7,
  });
  const start = (toolCallId: string, toolCallName = "page"): ToolCallStartEvent => ({ type: EventType.TOOL_CALL_START, toolCallId, toolCallName });
  const args = (toolCallId: string, delta: string): ToolCallArgsEvent => ({ type: EventType.TOOL_CALL_ARGS, toolCallId, delta });
  const end = (toolCallId: string): ToolCallEndEvent => ({ type: EventType.TOOL_CALL_END, toolCallId });
  const frames = [start("good"), start("large"), start("ignored", "other"), start("malformed"), start("empty"),
    args("good", '{"x":'), args("large", '{"x":10'), args("ignored", "{}"), args("malformed", "{"),
    args("large", "}"), args("good", "1}"), end("ignored"), end("large"), end("malformed"), end("empty"), end("good")];
  expect(back(frames, bounded)).toEqual([{ kind: "tool_use", id: "good", name: "page", input: { x: 1 } }]);
  expect(bounded.toolCalls.size).toBe(0);
  expect(back(frames)).toEqual([
    { kind: "tool_use", id: "ignored", name: "other", input: {} },
    { kind: "tool_use", id: "large", name: "page", input: { x: 10 } },
    { kind: "tool_use", id: "malformed", name: "page", input: "{" },
    { kind: "tool_use", id: "empty", name: "page", input: {} },
    { kind: "tool_use", id: "good", name: "page", input: { x: 1 } },
  ]);
});
