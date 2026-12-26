import { arrayField, asRecord, flattenContent, sseRecord, type FakeModelWire, type FakeTurn } from "./fake-model-wire.js";

export function googleTurnSse({ turn }: { turn: FakeTurn }): string {
  const parts: object[] = [];
  if (turn.text) parts.push({ text: turn.text });
  for (const call of turn.toolCalls ?? []) parts.push({ functionCall: { name: call.name, args: call.input, id: call.id } });
  return sseRecord({
    candidates: [{ content: { parts, role: "model" }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
  });
}

export const generateContentWire: FakeModelWire = {
  discover: (url) => url.pathname.startsWith("/v1beta/models"),
  generate: (url) => url.href.includes(":streamGenerateContent"),
  models: { models: [] },
  formatErrorResponse: (message) => ({ error: { code: 500, message, status: "INTERNAL" } }),
  render: (turn) => googleTurnSse({ turn }),
  toolResults: (request) => arrayField(request.body, "contents")
    .flatMap((content) => arrayField(content, "parts"))
    .map((part) => asRecord(part).functionResponse)
    .filter(Boolean)
    .map(asRecord)
    .map(({ id, response }) => ({
      toolUseId: String(id ?? ""),
      content: flattenContent(asRecord(response).content),
      isError: asRecord(response).isError === true,
    })),
};
