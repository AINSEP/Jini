import type { IncomingHttpHeaders } from "node:http";

export interface FakeToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: Record<string, unknown>;
}

export interface FakeTurn {
  readonly text?: string;
  readonly toolCalls?: readonly FakeToolCall[];
}

export interface CapturedModelRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: unknown;
}

export interface CapturedToolResult {
  readonly toolUseId: string;
  readonly content: string;
  readonly isError: boolean;
}

export interface FakeModelWire {
  discover(url: URL): boolean;
  generate(url: URL): boolean;
  readonly models: object;
  formatErrorResponse(message: string): object;
  render(turn: FakeTurn, messageId: string): string;
  toolResults(request: CapturedModelRequest): CapturedToolResult[];
}

export function sseRecord(data: object, event?: string): string {
  const header = event ? `event: ${event}\n` : "";
  return `${header}data: ${JSON.stringify(data)}\n\n`;
}

function contentPart(part: unknown): string | undefined {
  if (part && typeof part === "object" && "text" in part && typeof part.text === "string") return part.text;
  return JSON.stringify(part);
}

export function flattenContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(contentPart).join("");
  return content === undefined ? "" : JSON.stringify(content);
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

export function arrayField(object: unknown, key: string): unknown[] {
  const field = asRecord(object)[key];
  return Array.isArray(field) ? field : [];
}
