import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import type { Request } from "express";
import { describe, expect, test, vi } from "vitest";
import { failRequest, readValueMutation, resolvePrincipal, VALUE_MUTATION_REQUIRED } from "../http-request.js";
import type { SettingsHttpOptions } from "../index.js";
import { createCapturingResponse } from "./settings-fixture.js";

const forbiddenMapping = { matches: (error: unknown) => error instanceof RangeError, status: 418, code: "MAPPED", message: "Select a supported range." };
// Malformed-input fixture: these helpers never read the request, so an empty object stands in for it.
const request = {} as Request;

describe("failRequest", () => {
  test("before headers, writes the first matching mapping", () => {
    const { res, capture } = createCapturingResponse();
    failRequest({ response: res, error: new RangeError("bad range"), mappings: [forbiddenMapping] }, {});
    expect(capture).toMatchObject({ statusCode: 418, jsonBody: { error: "Select a supported range.", code: "MAPPED" } });
    expect(res.end).not.toHaveBeenCalled();
  });
  test.each([false, true])("reports an unmapped fault once with headers sent=%s", (headersSent) => {
    const { res, capture } = createCapturingResponse();
    Object.assign(res, { headersSent });
    const id = "ERR-AAAA-BBBB-CCCC-0001";
    const { reporter, reports } = createRecordingReporter({ ids: [id], iso: "2026-01-01T00:00:00Z" });
    failRequest({ response: res, error: new Error("private-settings-canary"), mappings: [] }, { reporter });
    expect(reports.map(report => report.context.incidentId)).toEqual([id]);
    if (headersSent) {
      expect(res.end).toHaveBeenCalledTimes(1);
      expect(capture.jsonBody).toBeUndefined();
    } else {
      expect(capture).toMatchObject({ statusCode: 500, jsonBody: {
        error: "The server could not finish this settings request. Try again.", code: "INTERNAL_ERROR", requestId: id,
      } });
    }
  });
  test("after headers, reports the error and ends the response without a body", () => {
    const { res, capture } = createCapturingResponse(); Object.assign(res, { headersSent: true });
    const onError = vi.fn<NonNullable<SettingsHttpOptions["onError"]>>();
    const error = new Error("late failure");
    failRequest({ response: res, error, mappings: [forbiddenMapping] }, { onError });
    expect(onError).toHaveBeenCalledWith({ operation: "settings-request", error, requestId: expect.stringMatching(/^ERR-/) });
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(capture.jsonBody).toBeUndefined();
  });
  test("after headers, still ends the response when the reporter throws", () => {
    const { res } = createCapturingResponse(); Object.assign(res, { headersSent: true });
    failRequest({ response: res, error: new Error("late"), mappings: [] }, { onError: () => { throw new Error("reporter broke"); } });
    expect(res.end).toHaveBeenCalledTimes(1);
  });
  test("after headers, ends the response when no reporter is configured", () => {
    const { res } = createCapturingResponse(); Object.assign(res, { headersSent: true });
    failRequest({ response: res, error: new Error("late"), mappings: [] }, {});
    expect(res.end).toHaveBeenCalledTimes(1);
  });
});

describe("resolvePrincipal", () => {
  const { res } = createCapturingResponse();
  test("returns the resolved principal once ready", async () => {
    const principalResolver = vi.fn(async () => ({ id: "me" }));
    expect(await resolvePrincipal({ ready: Promise.resolve(), principalResolver }, { request, response: res })).toEqual({ id: "me" });
    expect(principalResolver).toHaveBeenCalledWith({ request, response: res });
  });
  test("preserves a readiness failure without resolving", async () => {
    const principalResolver = vi.fn(() => ({ id: "me" }));
    await expect(resolvePrincipal({ ready: Promise.reject(new Error("not ready")), principalResolver }, { request, response: res })).rejects.toThrow("not ready");
    expect(principalResolver).not.toHaveBeenCalled();
  });
  test("preserves a resolver rejection", async () => {
    const principalResolver = vi.fn(async (): Promise<{ id: string } | null> => { throw new Error("token store down"); });
    await expect(resolvePrincipal({ ready: Promise.resolve(), principalResolver }, { request, response: res })).rejects.toThrow("token store down");
  });
  test("passes a null principal through", async () => {
    expect(await resolvePrincipal({ ready: Promise.resolve(), principalResolver: () => null }, { request, response: res })).toBeNull();
  });
});

describe("readValueMutation", () => {
  const complete = { namespace: "preferences", key: "color", scope: "user", valueJson: 0 };
  test.each(["set", "clear"] as const)("%s accepts a complete body", (operation) => {
    expect(readValueMutation({ body: complete, operation })).toEqual({ namespace: "preferences", key: "color", scope: "user" });
  });
  test("set requires valueJson to be present, even as undefined", () => {
    const { valueJson: _omitted, ...withoutValue } = complete;
    expect(readValueMutation({ body: withoutValue, operation: "set" })).toBeNull();
    expect(readValueMutation({ body: { ...withoutValue, valueJson: undefined }, operation: "set" })).toEqual({ namespace: "preferences", key: "color", scope: "user" });
  });
  test("clear does not require valueJson", () => {
    const { valueJson: _omitted, ...withoutValue } = complete;
    expect(readValueMutation({ body: withoutValue, operation: "clear" })).toEqual({ namespace: "preferences", key: "color", scope: "user" });
  });
  test.each([
    { namespace: "" }, { namespace: undefined }, { key: "" }, { key: undefined }, { scope: "tenant" }, { scope: "constructor" }, { scope: undefined },
  ])("rejects %j", (override) => {
    expect(readValueMutation({ body: { ...complete, ...override }, operation: "clear" })).toBeNull();
  });
  test("stringifies non-string namespace and key", () => {
    expect(readValueMutation({ body: { ...complete, namespace: 7, key: true }, operation: "clear" })).toEqual({ namespace: "7", key: "true", scope: "user" });
  });
  test("names valueJson only in the set requirement", () => {
    expect(VALUE_MUTATION_REQUIRED).toEqual({
      set: "namespace, key, scope (global|workspace|user), and valueJson are required",
      clear: "namespace, key, and scope (global|workspace|user) are required",
    });
  });
});
