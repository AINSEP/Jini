import { arrayField, asRecord, flattenContent, sseRecord, type FakeModelWire, type FakeTurn } from "./fake-model-wire.js";

type Block = { start: object; delta: object };

function contentBlocks(turn: FakeTurn): Block[] {
  const blocks: Block[] = [];
  if (turn.text) blocks.push({ start: { type: "text", text: "" }, delta: { type: "text_delta", text: turn.text } });
  for (const call of turn.toolCalls ?? []) {
    blocks.push({
      start: { type: "tool_use", id: call.id, name: call.name, input: {} },
      delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) },
    });
  }
  return blocks;
}

function event(type: string, fields: object = {}): string {
  return sseRecord({ type, ...fields }, type);
}

export function anthropicTurnSse({ turn, messageId }: { turn: FakeTurn; messageId: string }): string {
  return [
    event("message_start", {
      message: { id: messageId, type: "message", role: "assistant", content: [], model: "fake-model", stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } },
    }),
    ...contentBlocks(turn).flatMap((block, index) => [
      event("content_block_start", { index, content_block: block.start }),
      event("content_block_delta", { index, delta: block.delta }),
      event("content_block_stop", { index }),
    ]),
    event("message_delta", {
      delta: { stop_reason: turn.toolCalls?.length ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 5 },
    }),
    event("message_stop"),
  ].join("");
}

export const messagesWire: FakeModelWire = {
  discover: (url) => url.pathname.endsWith("/v1/models"),
  generate: (url) => url.pathname.endsWith("/v1/messages"),
  models: { data: [], has_more: false },
  formatErrorResponse: (message) => ({ type: "error", error: { type: "api_error", message } }),
  render: (turn, messageId) => anthropicTurnSse({ turn, messageId }),
  toolResults: (request) => arrayField(request.body, "messages")
    .flatMap((message) => arrayField(message, "content"))
    .map(asRecord)
    .filter((block) => block.type === "tool_result")
    .map((block) => ({
      toolUseId: String(block.tool_use_id ?? ""),
      content: flattenContent(block.content),
      isError: block.is_error === true,
    })),
};
