import { EventEmitter } from "node:events";
import type { Response } from "express";
import { vi } from "vitest";

export function createCapturingResponse() {
  const capture = { statusCode: 200, jsonBody: undefined as unknown, frames: "", headers: {} as Record<string, string> };
  const emitter = new EventEmitter();
  const res = Object.assign(emitter, {
    headersSent: false, destroyed: false, writableEnded: false,
    status(code: number) { capture.statusCode = code; return this; },
    json(body: unknown) { capture.jsonBody = body; return this; },
    writeHead(code: number, headers: Record<string, string>) { capture.statusCode = code; capture.headers = headers; this.headersSent = true; return this; },
    write(frame: string) { capture.frames += frame; return true; },
    end: vi.fn(function (this: { writableEnded: boolean }) { this.writableEnded = true; }),
  });
  return { res: res as unknown as Response, capture };
}
