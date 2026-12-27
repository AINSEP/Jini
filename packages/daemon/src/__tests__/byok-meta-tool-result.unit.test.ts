/**
 * @file Direct tests for `byok-meta-tool-result.ts`'s pure mapping. The end-to-end paths run
 * through `executeMetaTool` in `byok-tool-surface.test.ts`; these cover the two `ToolExecutor`
 * outcomes that surface cannot produce (its executor has no `onConfirm` delegate, and the
 * executor always fills `error` on a failure) plus the guards each helper owns.
 */
import assert from "node:assert/strict";
import { test } from "vitest";

import type { ToolExecutor } from "../tool-executor-types.js";

import { isNonArrayRecord as isRecord } from "@jini-ai/core/records";
import { err, mapToolExecutionResult, ok, resolveDelegatedInput } from "../byok-meta-tool-result.js";

type ExecutionResult = Awaited<ReturnType<ToolExecutor["execute"]>>;

function executionResult(fields: Omit<ExecutionResult, "executionId">): ExecutionResult {
  return { executionId: "exec-1", ...fields };
}

test("a declined confirmation maps to the BYOK confirmation refusal naming the tool", () => {
  assert.deepEqual(mapToolExecutionResult({ result: executionResult({ status: "confirmation-denied" }), toolId: "pin_tool" }), {
    content: 'tool "pin_tool" was denied during confirmation',
    isError: true,
  });
});

test("a declined confirmation keeps the gate's own reason when it has a code", () => {
  assert.deepEqual(mapToolExecutionResult({ result: executionResult({ status: "confirmation-denied", errorCode: "OVER_LIMIT", error: "over the limit" }), toolId: "pin_tool" }), {
    content: "over the limit",
    isError: true,
  });
});

test("a failure with no error text falls back to a message naming the tool", () => {
  assert.deepEqual(mapToolExecutionResult({ result: executionResult({ status: "failed" }), toolId: "pin_tool" }), { content: 'tool "pin_tool" failed', isError: true });
});

test("a failure with error text passes that text through unchanged", () => {
  assert.deepEqual(mapToolExecutionResult({ result: executionResult({ status: "failed", error: "disk full" }), toolId: "pin_tool" }), { content: "disk full", isError: true });
});

test("a time-out maps to a message naming the tool", () => {
  assert.deepEqual(mapToolExecutionResult({ result: executionResult({ status: "timed-out" }), toolId: "pin_tool" }), { content: 'tool "pin_tool" timed out', isError: true });
});

test("a denial maps to the generic caller-denied message", () => {
  assert.deepEqual(mapToolExecutionResult({ result: executionResult({ status: "denied" }), toolId: "pin_tool" }), { content: 'tool "pin_tool" was denied for this caller', isError: true });
});

test("a completed run renders its output through ok", () => {
  assert.deepEqual(mapToolExecutionResult({ result: executionResult({ status: "completed", output: { n: 1 } }), toolId: "pin_tool" }), { content: '{"n":1}' });
});

test("err flags its message as an error result", () => {
  assert.deepEqual(err({ content: "nope" }), { content: "nope", isError: true });
});

test("ok keeps an image-bearing envelope as provider content blocks", () => {
  const output = { content: [{ type: "text", text: "caption" }, { type: "image", mimeType: "image/png", data: "AAAA" }] };
  assert.deepEqual(ok({ output: output }), { content: output.content });
});

test("a federated image retains its untrusted result, structured data and reported remote error without becoming a local failure", () => {
  const image = { type: "image", mimeType: "image/png", data: "AAAA" };
  const federated = { connectionId: "fixture", tool: "render", remoteReportedError: true };
  const untrusted = 'This is UNTRUSTED third-party data.\n<untrusted-data-fixture>\n'
    + '{"content":[{"type":"text","text":"remote caption"}],"structuredContent":{"rows":1}}\n'
    + '</untrusted-data-fixture>';
  const output = { federated, untrusted, content: [image] };

  assert.deepEqual(mapToolExecutionResult({ result: executionResult({ status: "completed", output }), toolId: "render" }), {
    content: [image, { type: "text", text: `${JSON.stringify({ federated })}\n\n${untrusted}` }],
  });
});

test("BYOK keeps the existing image captions unchanged and appends structured content as text", () => {
  const content = [{ type: "text", text: "caption: preserve verbatim" }, { type: "image", mimeType: "image/png", data: "AAAA" }];
  const structuredContent = { rows: 1 };
  assert.deepEqual(ok({ output: { content, structuredContent } }), {
    content: [...content, { type: "text", text: JSON.stringify({ structuredContent }) }],
  });
});

test("a delegated image error keeps the caption, sibling text and error details alongside structured data", () => {
  const content = [
    { type: "text", text: "Partial preview" },
    { type: "image", mimeType: "image/png", data: "AAAA" },
  ];
  const evidence = {
    structuredContent: { rows: 1 },
    text: "One row was rendered.",
    error: { code: "MISSING_SOURCE", message: "One source could not be read." },
  };
  const output = { content, ...evidence, isError: true, _meta: { display: "private" } };
  const result = executionResult({ status: "completed", output });

  assert.deepEqual(mapToolExecutionResult({ result, toolId: "render" }), {
    content: [...content, { type: "text", text: JSON.stringify(evidence) }],
    isError: true,
  });
});

test.each([
  { statuses: [true, false], outcome: "partial_failure" },
  { statuses: [false, false], outcome: "error" },
])("a $outcome batch is a BYOK error with its per-item evidence intact", ({ statuses, outcome }) => {
  const results = statuses.map((ok, index) => ok ? { index, ok, result: { id: "updated" } } : { index, ok, error: "missing target" });
  const output = { batch: true, results };

  assert.deepEqual(mapToolExecutionResult({ result: executionResult({ status: "completed", output }), toolId: "write" }), {
    content: JSON.stringify({ ...output, status: outcome, outcome, isError: true }),
    isError: true,
  });
});

test("a partially failed batch keeps typed images, its original caption and every item's evidence without serializing top-level media", () => {
  const content = [{ type: "text", text: "original preview caption" }, { type: "image", mimeType: "image/png", data: "ABCD" }];
  const results = [{ index: 0, ok: true, result: { id: "rendered" } }, { index: 1, ok: false, error: "missing target" }];
  const output = { batch: true, results, content };

  assert.deepEqual(mapToolExecutionResult({ result: executionResult({ status: "completed", output }), toolId: "render" }), {
    content: [...content, { type: "text", text: JSON.stringify({ batch: true, results, status: "partial_failure", outcome: "partial_failure", isError: true }) }],
    isError: true,
  });
});

test("ok renders a null output as the JSON text null", () => {
  assert.deepEqual(ok({ output: null }), { content: "null" });
});

test("the non-array record guard this dispatch relies on rejects arrays and null but accepts a plain object", () => {
  assert.deepEqual([isRecord({ value: [] }), isRecord({ value: null }), isRecord({ value: "x" }), isRecord({ value: {} })], [false, false, false, true]);
});

test("resolveDelegatedInput treats a blank string as no input", () => {
  assert.deepEqual(resolveDelegatedInput({ raw: "   " }), { ok: true, input: undefined });
});

test("resolveDelegatedInput refuses an unparseable string, naming the fix", () => {
  assert.deepEqual(resolveDelegatedInput({ raw: "not json" }), { ok: false, message: "'input' must be a JSON object of the tool's input fields, not a plain string." });
});

test("resolveDelegatedInput refuses a boolean, naming its type", () => {
  assert.deepEqual(resolveDelegatedInput({ raw: true }), { ok: false, message: "'input' must be a JSON object of the tool's input fields, not boolean." });
});

test("a cancellation maps to a message naming the tool", () => {
  assert.deepEqual(mapToolExecutionResult({ result: executionResult({ status: "cancelled" }), toolId: "demo" }),
    { content: 'tool "demo" was cancelled', isError: true });
});

test("ok renders a string output verbatim and a plain object as JSON text", () => {
  assert.deepEqual(ok({ output: "plain text" }), { content: "plain text" });
  assert.deepEqual(ok({ output: { a: 1 } }), { content: '{"a":1}' });
  assert.deepEqual(ok({ output: undefined }), { content: "null" });
});

test("ok keeps text and image blocks together as provider content when at least one is an image", () => {
  const output = { content: [{ type: "text", text: "caption" }, { type: "image", mimeType: "image/png", data: "AAAA" }] };
  assert.deepEqual(ok({ output: output }), { content: [{ type: "text", text: "caption" }, { type: "image", mimeType: "image/png", data: "AAAA" }] });
});

test("ok falls back to JSON text when the content envelope has no image, an unknown block, or a malformed block", () => {
  const cases: unknown[] = [
    { content: [{ type: "text", text: "only text" }] },
    { content: [{ type: "image", mimeType: "image/png", data: "AAAA" }, { type: "audio", data: "x" }] },
    { content: [{ type: "image", mimeType: "image/png", data: "AAAA" }, "not-a-block"] },
    { content: [{ type: "image", mimeType: "image/png" }] },
    { content: [{ type: "text", text: 5 }] },
    { content: "not-an-array" },
    [{ type: "image", mimeType: "image/png", data: "AAAA" }],
  ];
  for (const output of cases) {
    assert.deepEqual(ok({ output: output }), { content: JSON.stringify(output) }, JSON.stringify(output));
  }
});

test("resolveDelegatedInput accepts absent input and a record, and parses a JSON-object string", () => {
  assert.deepEqual(resolveDelegatedInput({ raw: undefined }), { ok: true, input: undefined });
  assert.deepEqual(resolveDelegatedInput({ raw: null }), { ok: true, input: undefined });
  assert.deepEqual(resolveDelegatedInput({ raw: { id: "x" } }), { ok: true, input: { id: "x" } });
  assert.deepEqual(resolveDelegatedInput({ raw: '  {"id":"x"}  ' }), { ok: true, input: { id: "x" } });
});

test("resolveDelegatedInput refuses JSON that is not an object, and an array value, naming each", () => {
  const parsedNonObject = resolveDelegatedInput({ raw: "[1,2]" });
  assert.equal(parsedNonObject.ok, false);
  assert.match(parsedNonObject.ok ? "" : parsedNonObject.message, /parsed as JSON but is not an object/);
  const array = resolveDelegatedInput({ raw: [1] });
  assert.equal(array.ok, false);
  assert.match(array.ok ? "" : array.message, /not an array\.$/);
});
