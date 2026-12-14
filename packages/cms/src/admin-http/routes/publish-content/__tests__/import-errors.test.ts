import { TokenAlreadyRedeemedError, TokenExpiredError } from "@jini-ai/core/gated-mutations";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { expect, it } from "vitest";

import { RestorePointUnavailableError } from "../../../../publish/content/execute-import.js";
import { PublishContentBundleNotFoundError } from "../../../../publish/content/gated-hooks.js";
import { knownImportErrorResponse, type ImportErrorHost } from "../import-errors.js";

class FakeForbidden extends Error { constructor(message: string, readonly reasonCode: string) { super(message); } }
class FakeStale extends Error {}
class FakePlugin extends Error {}

const host: ImportErrorHost = {
  readForbiddenReason: ({ error }) => (error instanceof FakeForbidden ? { message: error.message, reasonCode: error.reasonCode } : undefined),
  isStalePlan: ({ error }) => error instanceof FakeStale,
  pluginHookBody: ({ error }) => (error instanceof FakePlugin ? { error: "A plugin refused this change.", code: "PLUGIN_HOOK_FAILED", pluginId: "p1", errorId: "e1" } : undefined),
};

it("expired and redeemed tokens remain distinct and plugin text stays redacted", () => {
  // Typed token refusals keep their own message, carry no incident id and record nothing.
  const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
  const expired = knownImportErrorResponse({ err: new TokenExpiredError({ message: "expired msg" }), host }, { reporter });
  const redeemed = knownImportErrorResponse({ err: new TokenAlreadyRedeemedError({ message: "redeemed msg" }), host }, { reporter });
  expect(expired).toEqual({ status: 409, body: { error: "expired msg", code: "TOKEN_EXPIRED" } });
  expect(redeemed).toEqual({ status: 409, body: { error: "redeemed msg", code: "TOKEN_ALREADY_REDEEMED" } });
  expect(JSON.stringify([expired, redeemed])).not.toContain("ERR-");
  expect(reports).toHaveLength(0);
  const plugin = knownImportErrorResponse({ err: new FakePlugin("secret /etc/path SQL token=abc"), host });
  expect(plugin).toEqual({ status: 500, body: { error: "A plugin refused this change.", code: "PLUGIN_HOOK_FAILED", pluginId: "p1", errorId: "e1" } });
  expect(JSON.stringify(plugin)).not.toContain("secret");
});

it("keeps the exact 403/409/404 distinction and answers undefined for unknown failures", () => {
  expect(knownImportErrorResponse({ err: new FakeForbidden("no", "FORBIDDEN_X"), host })).toEqual({ status: 403, body: { error: "no", code: "FORBIDDEN_X" } });
  expect(knownImportErrorResponse({ err: new FakeStale("stale"), host })).toEqual({ status: 409, body: { error: "stale", code: "PLAN_STALE" } });
  expect(knownImportErrorResponse({ err: new RestorePointUnavailableError({ message: "rp" }), host })?.status).toBe(409);
  expect(knownImportErrorResponse({ err: new PublishContentBundleNotFoundError({ message: "b" }), host })).toEqual({ status: 404, body: { error: "b", code: "BUNDLE_NOT_FOUND" } });
  expect(knownImportErrorResponse({ err: new Error("private driver detail"), host })).toBeUndefined();
  expect(knownImportErrorResponse({ err: "string", host })).toBeUndefined();
});

it("keeps the stale-plan code without leaking a non-Error classifier value", () => {
  const stale = "private upstream detail";
  const response = knownImportErrorResponse({ err: stale, host: { ...host, isStalePlan: ({ error }) => error === stale } });
  // An unconfirmed (non-Error) value never renders: the stale arm answers an empty message, not the value.
  expect(response).toStrictEqual({ status: 409, body: { code: "PLAN_STALE", error: "" } });
  expect(JSON.stringify(response)).not.toContain("private upstream detail");
});
