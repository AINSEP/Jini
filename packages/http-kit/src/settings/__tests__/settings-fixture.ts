import type { Response } from "express";

/** Response capture for the retained settings error writer. */
export function createCapturingResponse() {
  const capture = { statusCode: 200, jsonBody: undefined as unknown };
  const res = {
    status(code: number) { capture.statusCode = code; return this; },
    json(body: unknown) { capture.jsonBody = body; return this; },
  };
  return { res: res as unknown as Pick<Response, "status" | "json">, capture };
}
