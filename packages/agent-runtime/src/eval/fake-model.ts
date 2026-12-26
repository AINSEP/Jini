import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { messagesWire } from "./fake-model-messages.js";
import { generateContentWire } from "./fake-model-generate-content.js";
import type { CapturedModelRequest, FakeModelWire, FakeTurn } from "./fake-model-wire.js";

export { anthropicTurnSse } from "./fake-model-messages.js";
export { googleTurnSse } from "./fake-model-generate-content.js";
export type { CapturedModelRequest, CapturedToolResult, FakeToolCall, FakeTurn } from "./fake-model-wire.js";
export type FakeModelProtocol = "anthropic" | "google";
export type ScriptedTurn = FakeTurn | ((request: CapturedModelRequest) => FakeTurn);
export interface StartFakeModelServerOptions { readonly turns?: readonly ScriptedTurn[] }

export interface FakeModelServer {
  readonly protocol: FakeModelProtocol;
  readonly baseUrl: string;
  enqueue(...turns: ScriptedTurn[]): void;
  remainingTurns(): number;
  generationRequests(): readonly CapturedModelRequest[];
  allRequests(): readonly CapturedModelRequest[];
  close(): Promise<void>;
}

const WIRE: Record<FakeModelProtocol, FakeModelWire> = { anthropic: messagesWire, google: generateContentWire };

function parseBody(raw: string): unknown {
  if (raw === "") return null;
  try {
    return JSON.parse(raw);
  } catch {
    // Keep malformed requests visible in evidence without retaining an arbitrarily large error body.
    return { __parseError: raw.slice(0, 500) };
  }
}

function capture(request: IncomingMessage, chunks: Buffer[]): CapturedModelRequest {
  return { method: request.method ?? "GET", url: request.url ?? "", headers: request.headers, body: parseBody(Buffer.concat(chunks).toString("utf8")) };
}

function json(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function generate({
  wire, request, response, queue, generation,
}: {
  wire: FakeModelWire;
  request: CapturedModelRequest;
  response: ServerResponse;
  queue: ScriptedTurn[];
  generation: CapturedModelRequest[];
}): void {
  generation.push(request);
  const scripted = queue.shift();
  // A generation outside the script is a fixture failure and remains in captured evidence.
  if (!scripted) return json(response, 500, wire.formatErrorResponse("fake model server: no scripted turn left for this request"));
  let body: string;
  try {
    const turn = typeof scripted === "function" ? scripted(request) : scripted;
    body = wire.render(turn, `msg_fake_${generation.length}`);
  } catch (error) {
    // A response body for the test client, not a log line: the script author needs the thrown text.
    // This test server returns the script failure to its test client.
    return json(response, 500, wire.formatErrorResponse(`fake model server: scripted turn failed: ${String(error)}`));
  }
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  response.end(body);
}

export async function startFakeModelServer(
  { protocol }: { protocol: FakeModelProtocol },
  { turns = [] }: StartFakeModelServerOptions = {},
): Promise<FakeModelServer> {
  const wire = WIRE[protocol];
  const queue = [...turns];
  const all: CapturedModelRequest[] = [];
  const generation: CapturedModelRequest[] = [];
  const server = createServer((req, response) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const request = capture(req, chunks);
      all.push(request);
      const url = new URL(request.url, "http://127.0.0.1");
      // Only generation routes consume scripted turns. Discovery tools often probe before a chat.
      if (request.method === "GET" && wire.discover(url)) return json(response, 200, wire.models);
      if (request.method === "POST" && wire.generate(url)) return generate({ wire, request, response, queue, generation });
      return json(response, 404, wire.formatErrorResponse(`fake model server: unhandled ${request.method} ${request.url}`));
    });
  });
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  return {
    protocol,
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    enqueue: (...next) => { queue.push(...next); },
    remainingTurns: () => queue.length,
    generationRequests: () => generation.slice(),
    allRequests: () => all.slice(),
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
      // Force active requests closed after disabling the listener, avoiding a connection race.
      server.closeAllConnections();
    }),
  };
}

export function toolResultsIn({ protocol, request }: { protocol: FakeModelProtocol; request: CapturedModelRequest }) {
  return WIRE[protocol].toolResults(request);
}
